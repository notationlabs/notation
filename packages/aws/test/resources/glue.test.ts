import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  GlueClassifier,
  GlueConnection,
  GlueRegistry,
  GlueResourcePolicy,
  GlueSchema,
  GlueTable,
} from "src/resources/glue";
import { refusal, useFakeAws } from "../fake-aws";
import { sdkClient } from "./fake-aws-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Entry = Record<string, any>;
const ACCOUNT = "123456789012";
const PASSWORD = "first-password-4711";

let registry: Entry | undefined;
let schema: Entry | undefined;
let classifier: Entry | undefined;
let policy: { text: string; hash: number } | undefined;
let connection: Entry | undefined;
let table: Entry | undefined;
let tags: Record<string, Record<string, string>>;
/** The errors that the next calls throw after they took effect, by name. */
let failures: Record<string, Error[]>;
/** Runs once before the next update of the table, as a query engine would. */
let meanwhile: (() => void) | undefined;

const missing = () => refusal("EntityNotFoundException", 400, "Not found");
const existing = () => refusal("AlreadyExistsException", 400, "Exists");
const lost = () => refusal("InternalServiceException", 500, "No answer");
const live = (entry: Entry | undefined): Entry => {
  if (!entry) throw missing();
  return entry;
};
const failAfter = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const defined = (input: Entry = {}) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const arnOf = (name: string) => `arn:aws:glue:us-west-2:${ACCOUNT}:${name}`;

const aws = useFakeAws({
  client: sdkClient("glue", "GlueClient"),
  classes: [
    GlueClassifier,
    GlueConnection,
    GlueRegistry,
    GlueResourcePolicy,
    GlueSchema,
    GlueTable,
  ],
  answers: {
    GetTags: ({ ResourceArn }) => ({ Tags: tags[ResourceArn] ?? {} }),
    TagResource: ({ ResourceArn, TagsToAdd }) =>
      void (tags[ResourceArn] = { ...tags[ResourceArn], ...TagsToAdd }),
    UntagResource({ ResourceArn, TagsToRemove }) {
      for (const key of TagsToRemove) delete tags[ResourceArn]![key];
    },

    GetRegistry() {
      const answer = { ...live(registry) };
      if (answer.Status === "DELETING" && --registry!.reads < 0) {
        registry = undefined;
      }
      return answer;
    },
    CreateRegistry({ RegistryName, Description, Tags }) {
      if (registry) throw existing();
      const RegistryArn = arnOf(`registry/${RegistryName}`);
      registry = {
        RegistryName,
        RegistryArn,
        Description,
        Status: "AVAILABLE",
      };
      tags[RegistryArn] = Tags ?? {};
      failAfter("CreateRegistry");
    },
    UpdateRegistry({ Description }) {
      if (!Description) throw refusal("InvalidInputException");
      live(registry).Description = Description;
    },
    DeleteRegistry: () =>
      void Object.assign(live(registry), { Status: "DELETING", reads: 2 }),

    GetSchema() {
      const answer = { ...live(schema) };
      if (answer.SchemaStatus === "PENDING") schema!.SchemaStatus = "AVAILABLE";
      if (answer.SchemaStatus === "DELETING") schema = undefined;
      return answer;
    },
    CreateSchema({ SchemaName, RegistryId, Tags, ...settings }) {
      const SchemaArn = arnOf(
        `schema/${RegistryId.RegistryName}/${SchemaName}`,
      );
      schema = {
        ...settings,
        SchemaArn,
        SchemaCheckpoint: 1,
        SchemaStatus: "PENDING",
      };
      tags[SchemaArn] = Tags ?? {};
      return { SchemaVersionStatus: versionStatus };
    },
    UpdateSchema({ Description, Compatibility, SchemaVersionNumber }) {
      const entry = live(schema);
      if (Compatibility && Compatibility === entry.Compatibility) {
        throw refusal("InvalidInputException", 400, "Same compatibility");
      }
      if (Compatibility && !SchemaVersionNumber?.VersionNumber) {
        throw refusal("InvalidInputException", 400, "No checkpoint");
      }
      Object.assign(entry, defined({ Description, Compatibility }), {
        SchemaCheckpoint: SchemaVersionNumber.VersionNumber,
      });
    },
    DeleteSchema: () => void (live(schema).SchemaStatus = "DELETING"),

    GetClassifier: () => ({ Classifier: live(classifier) }),
    CreateClassifier: (input) => void (classifier = input),
    UpdateClassifier: (input) => void (classifier = input),
    DeleteClassifier: () => void (classifier = undefined),

    GetResourcePolicy() {
      if (!policy) throw missing();
      return { PolicyInJson: policy.text, PolicyHash: `hash-${policy.hash}` };
    },
    PutResourcePolicy({ PolicyInJson, PolicyExistsCondition, ...input }) {
      if (
        (PolicyExistsCondition === "NOT_EXIST" && policy) ||
        (PolicyExistsCondition === "MUST_EXIST" &&
          input.PolicyHashCondition !== `hash-${policy?.hash}`)
      ) {
        throw refusal("ConditionCheckFailureException");
      }
      policy = { text: PolicyInJson, hash: (policy?.hash ?? 0) + 1 };
    },
    DeleteResourcePolicy({ PolicyHashCondition }) {
      if (PolicyHashCondition !== `hash-${policy?.hash}`) {
        throw refusal("ConditionCheckFailureException");
      }
      policy = undefined;
    },

    GetConnection({ HidePassword }) {
      const answer = structuredClone(live(connection));
      const state = answer.next?.shift();
      if (state)
        Object.assign(connection!, { Status: state, next: answer.next });
      if (HidePassword) {
        for (const name of Object.keys(answer.ConnectionProperties)) {
          if (name.endsWith("PASSWORD"))
            delete answer.ConnectionProperties[name];
        }
      }
      return { Connection: answer };
    },
    CreateConnection({ ConnectionInput, Tags }) {
      connection = { ...defined(ConnectionInput), ...states };
      tags[arnOf(`connection/${ConnectionInput.Name}`)] = Tags ?? {};
      failAfter("CreateConnection");
    },
    UpdateConnection({ ConnectionInput }) {
      failAfter("RefuseConnection");
      live(connection);
      connection = defined(ConnectionInput);
    },
    DeleteConnection: () => void (connection = undefined),

    GetTable: () => ({ Table: live(table) }),
    CreateTable({ CatalogId, DatabaseName, TableInput }) {
      if (table) throw existing();
      table = {
        ...defined(TableInput),
        CatalogId,
        DatabaseName,
        VersionId: "0",
      };
      table.Retention ??= 0;
      failAfter("CreateTable");
    },
    UpdateTable({ TableInput, VersionId }) {
      meanwhile?.();
      meanwhile = undefined;
      const entry = live(table);
      if (VersionId !== entry.VersionId) {
        throw refusal("ConcurrentModificationException");
      }
      failAfter("RefuseTable");
      table = { ...defined(TableInput), VersionId: String(+VersionId + 1) };
    },
    DeleteTable: () => void (table = undefined),
  },
});
let versionStatus: string;
/** The states of a new connection. */
let states: Entry;

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const lastInput = (name: string) =>
  aws.calls.filter(([call]) => call === name).at(-1)?.[1];
/** All that a plan or a log could show. */
const shown = () => JSON.stringify(aws.events);
/** Also what the files of the state have. */
const recorded = () =>
  shown() +
  readdirSync(aws.dir)
    .map((file) => readFileSync(join(aws.dir, file), "latin1"))
    .join("");
const LEAK = "LEAKED4711";
/** Deploys while Glue refuses the update and quotes the value of LEAK. */
const refusedWith = async (call: string, deploy: () => Promise<void>) => {
  failures[call] = [refusal("InvalidInputException", 400, `Bad value ${LEAK}`)];
  const error = await deploy().then(
    () => undefined,
    (error) => error,
  );
  expect(String(error?.message)).toContain("Bad value");
  expect(String(error.message)).not.toContain(LEAK);
  expect(recorded()).not.toContain(LEAK);
};

beforeEach(() => {
  registry = schema = classifier = policy = connection = table = undefined;
  tags = {};
  failures = {};
  meanwhile = undefined;
  versionStatus = "AVAILABLE";
  states = {};
});

describe("GlueRegistry", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new GlueRegistry("registry", {
        config: { RegistryName: "shop", ...config },
      });
    });

  it("creates, repairs and deletes a registry, and waits for the delete", async () => {
    await deploy({ Description: "Shop", Tags: { team: "shop" } });
    takeWrites();
    await deploy({ Description: "Shop", Tags: { team: "shop" } });
    expect(takeWrites()).toEqual([]);

    registry!.Description = "Other";
    tags[registry!.RegistryArn] = { extra: "1" };
    await deploy({ Description: "Shop", Tags: { team: "shop" } });
    expect(registry!.Description).toBe("Shop");
    expect(tags[registry!.RegistryArn]).toEqual({ team: "shop" });

    takeWrites();
    await aws.destroy();
    expect(registry).toBeUndefined();
    expect(takeWrites()).toEqual(["DeleteRegistry"]);
  });

  it("doesn't take over a registry of someone else", async () => {
    registry = {
      RegistryName: "shop",
      RegistryArn: "arn",
      Status: "AVAILABLE",
    };
    await expect(deploy()).rejects.toThrow("already has a registry named shop");
    await aws.destroy();
    expect(registry).toBeDefined();
  });

  it("doesn't take over the registry of a create without an answer", async () => {
    failures.CreateRegistry = [lost()];
    await expect(deploy()).rejects.toThrow();
    expect(registry).toBeDefined();
    takeWrites();
    await expect(deploy()).rejects.toThrow();
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to remove the description and to replace the registry", async () => {
    await deploy({ Description: "Shop" });
    takeWrites();
    await expect(deploy()).rejects.toThrow("can't remove the Description");
    await expect(deploy({ RegistryName: "other" })).rejects.toThrow();
    expect(takeWrites()).toEqual([]);
  });
});

describe("GlueSchema", () => {
  const config = {
    RegistryName: "shop",
    SchemaName: "orders",
    DataFormat: "JSON" as const,
    Compatibility: "BACKWARD" as const,
    SchemaDefinition: '{"type":"object"}',
  };
  const deploy = (changes: object = {}) =>
    aws.deploy(() => {
      new GlueSchema("schema", { config: { ...config, ...changes } });
    });

  it("sends only what differs, with the checkpoint as it is", async () => {
    await deploy({ Description: "Orders" });
    await deploy({ Description: "Orders" });
    expect(takeWrites()).toEqual(["CreateSchema"]);

    schema!.SchemaCheckpoint = 4;
    await deploy({ Description: "All orders" });
    expect(lastInput("UpdateSchema")).toEqual({
      SchemaId: { RegistryName: "shop", SchemaName: "orders" },
      Description: "All orders",
      SchemaVersionNumber: { VersionNumber: 4 },
    });
    await deploy({ Description: "All orders", Compatibility: "FULL" });
    expect(lastInput("UpdateSchema")).toEqual({
      SchemaId: { RegistryName: "shop", SchemaName: "orders" },
      Compatibility: "FULL",
      SchemaVersionNumber: { VersionNumber: 4 },
    });
    await aws.destroy();
    expect(schema).toBeUndefined();
  });

  it.each([
    [{ SchemaDefinition: "{}" }, "register the new definition"],
    [{ DataFormat: "AVRO" }, "can't change the DataFormat"],
    [{ SchemaName: "other" }, "Cannot replace"],
  ])("refuses a change that loses the versions: %o", async (changes, text) => {
    await deploy();
    takeWrites();
    await expect(deploy(changes)).rejects.toThrow(text);
    expect(takeWrites()).toEqual([]);
  });

  it("fails if Glue can't register the first version", async () => {
    versionStatus = "FAILURE";
    await expect(deploy()).rejects.toThrow(
      "couldn't register SchemaDefinition",
    );
  });
});

describe("GlueClassifier", () => {
  const deploy = (config: object) =>
    aws.deploy(() => {
      new GlueClassifier("csv", { config: { Name: "shop", ...config } });
    });
  const csv = (settings: object) => ({ CsvClassifier: settings });

  it("keeps the settings that someone else set", async () => {
    await deploy(csv({ Delimiter: ";", Header: ["id", "total"] }));
    Object.assign(classifier!.CsvClassifier, { Serde: "None", Version: 3 });
    await deploy(csv({ Delimiter: ",", Header: ["id", "total"] }));
    expect(classifier).toEqual(
      csv({
        Name: "shop",
        Delimiter: ",",
        Header: ["id", "total"],
        Serde: "None",
      }),
    );
    takeWrites();
    await deploy(csv({ Delimiter: ",", Header: ["id", "total"] }));
    expect(takeWrites()).toEqual([]);
  });

  it("takes another order of the columns for a change", async () => {
    await deploy(csv({ Header: ["id", "total"] }));
    classifier!.CsvClassifier.Header = ["total", "id"];
    await deploy(csv({ Header: ["id", "total"] }));
    expect(classifier!.CsvClassifier.Header).toEqual(["id", "total"]);
  });

  it.each([
    [{}, "Set exactly one of"],
    [{ ...csv({}), JsonClassifier: { JsonPath: "$" } }, "Set exactly one of"],
    [{ JsonClassifier: { JsonPath: "$" } }, "can't change the format"],
    [csv({ Delimiter: "," }), "removes CsvClassifier.Header"],
  ])("refuses %o", async (config, text) => {
    await deploy(csv({ Delimiter: ",", Header: ["id"] }));
    takeWrites();
    await expect(deploy(config)).rejects.toThrow(text);
    expect(takeWrites()).toEqual([]);
  });

  it("leaves a classifier of another format alone", async () => {
    await deploy(csv({ Delimiter: "," }));
    classifier = { JsonClassifier: { Name: "shop", JsonPath: "$" } };
    takeWrites();
    await expect(deploy(csv({ Delimiter: "," }))).rejects.toThrow(
      "isn't a CsvClassifier",
    );
    expect(takeWrites()).toEqual([]);
  });
});

describe("GlueResourcePolicy", () => {
  const document = (Action: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: "arn:aws:iam::210987654321:root" },
        Action,
        Resource: "*",
      },
    ],
  });
  const deploy = (Action = "glue:GetTable", config: object = {}) =>
    aws.deploy(() => {
      new GlueResourcePolicy("policy", {
        config: { Policy: document(Action), ...config },
      });
    });

  it("writes, repairs and deletes the policy", async () => {
    await deploy();
    expect(lastInput("PutResourcePolicy").PolicyExistsCondition).toBe(
      "NOT_EXIST",
    );
    // The same policy in another form isn't a change.
    policy!.text = JSON.stringify({
      ...document("glue:GetTable"),
      Statement: [
        {
          ...document("glue:GetTable").Statement[0],
          Action: ["glue:GetTable"],
        },
      ],
    });
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);

    policy = { text: JSON.stringify(document("glue:*")), hash: 7 };
    await deploy("glue:GetTable", { EnableHybrid: true });
    expect(lastInput("PutResourcePolicy")).toMatchObject({
      PolicyHashCondition: "hash-7",
      PolicyExistsCondition: "MUST_EXIST",
      EnableHybrid: "TRUE",
    });
    expect(JSON.parse(policy.text)).toEqual(document("glue:GetTable"));

    await aws.destroy();
    expect(policy).toBeUndefined();
  });

  it("never overwrites or deletes the policy of someone else", async () => {
    policy = { text: JSON.stringify(document("glue:*")), hash: 1 };
    await expect(deploy()).rejects.toThrow("already has a policy");
    expect(policy.hash).toBe(1);

    policy = undefined;
    await deploy();
    policy = { text: JSON.stringify(document("glue:*")), hash: 2 };
    await expect(aws.destroy()).rejects.toThrow("outside Notation");
    expect(policy.hash).toBe(2);
  });
});

describe("GlueConnection", () => {
  const jdbc = {
    CatalogId: ACCOUNT,
    Name: "shop-db",
    ConnectionType: "JDBC" as const,
    ConnectionProperties: {
      JDBC_CONNECTION_URL: "jdbc:mysql://db.example.com:3306/shop",
      USERNAME: "ana",
    },
  };
  const deploy = (config: object = {}, password?: { version: string }) =>
    aws.deploy(() => {
      const source =
        password &&
        new sources.Env("password", {
          config: { key: "GLUE_TEST_PASSWORD", version: password.version },
        });
      new GlueConnection("connection", {
        config: {
          ...jdbc,
          ...config,
          ...(source && { Password: source.credentials.value }),
        },
      });
    });
  const one = { version: "1" };

  beforeEach(() => vi.stubEnv("GLUE_TEST_PASSWORD", PASSWORD));

  it("sends the password only to Glue, and keeps it in later updates", async () => {
    await deploy({ Description: "Shop" }, one);
    expect(connection!.ConnectionProperties.PASSWORD).toBe(PASSWORD);
    await deploy({ Description: "Shop" }, one);
    expect(takeWrites()).toEqual(["CreateConnection"]);

    await deploy({ Description: "The shop" }, one);
    expect(connection).toMatchObject({
      Description: "The shop",
      ConnectionProperties: { PASSWORD },
    });
    vi.stubEnv("GLUE_TEST_PASSWORD", "second-password-0815");
    await deploy({ Description: "The shop" }, { version: "2" });
    expect(connection!.ConnectionProperties.PASSWORD).toBe(
      "second-password-0815",
    );
    expect(shown()).not.toMatch(/password-(4711|0815)/);
  });

  it("removes the password when the config uses a secret instead", async () => {
    await deploy({}, one);
    const { JDBC_CONNECTION_URL } = jdbc.ConnectionProperties;
    const ConnectionProperties = { JDBC_CONNECTION_URL, SECRET_ID: "shop-db" };
    await deploy({ ConnectionProperties });
    expect(connection!.ConnectionProperties).toEqual(ConnectionProperties);
  });

  it("asks for the password if Glue returns only the encrypted one", async () => {
    await deploy({}, one);
    const { PASSWORD: _, ...rest } = connection!.ConnectionProperties;
    connection!.ConnectionProperties = { ...rest, ENCRYPTED_PASSWORD: "x" };
    await expect(deploy({ Description: "New" }, one)).rejects.toThrow(
      "Raise the version of the source of Password",
    );
    await deploy({ Description: "New" }, { version: "3" });
    expect(connection!.ConnectionProperties).toEqual({ ...rest, PASSWORD });
  });

  it("keeps what someone else set, and hides it from errors", async () => {
    await deploy({ Description: "Shop", MatchCriteria: ["a"] });
    connection!.SparkProperties = { sfPassword: "someone-elses-secret" };
    connection!.ConnectionProperties.JDBC_ENFORCE_SSL = "true";
    await deploy({ Description: "The shop" });
    expect(connection).toEqual({
      Name: "shop-db",
      ConnectionType: "JDBC",
      Description: "The shop",
      ConnectionProperties: {
        ...jdbc.ConnectionProperties,
        JDBC_ENFORCE_SSL: "true",
      },
      SparkProperties: { sfPassword: "someone-elses-secret" },
    });
    failures.RefuseConnection = [
      refusal("InvalidInputException", 400, "Bad value someone-elses-secret"),
    ];
    const error = await deploy({ Description: "Again" }).catch((e) => e);
    expect(String(error.message)).toContain("Bad value");
    expect(String(error.message)).not.toContain("someone-elses-secret");
    expect(shown()).not.toContain("someone-elses-secret");
  });

  it.each([
    { ConnectionProperties: { API_TOKEN: LEAK } },
    { ConnectionProperties: { KAFKA_CLIENT_KEY_PASSWORD: LEAK } },
    { AthenaProperties: { any: LEAK } },
    {
      AuthenticationConfiguration: {
        AuthenticationType: "OAUTH2",
        OAuth2Properties: { TokenUrlParametersMap: { any: LEAK } },
      },
    },
  ])("hides what an update sends back: %o", async (theirs) => {
    await deploy({ Description: "Shop" });
    for (const [name, value] of Object.entries(theirs)) {
      connection![name] = { ...connection![name], ...value };
    }
    await refusedWith("RefuseConnection", () => deploy({ Description: "New" }));
    await deploy({ Description: "New" });
    expect(connection).toMatchObject(theirs);
  });

  it("hides a live password that is the same as another setting", async () => {
    const ConnectionProperties = {
      ...jdbc.ConnectionProperties,
      USERNAME: PASSWORD,
    };
    await deploy({ ConnectionProperties }, one);
    failures.RefuseConnection = [
      refusal("InvalidInputException", 400, `Bad value ${PASSWORD}`),
    ];
    const error = await deploy(
      { ConnectionProperties, Description: "New" },
      one,
    ).catch((e) => e);
    expect(String(error.message)).toContain("Bad value");
    expect(String(error.message)).not.toContain(PASSWORD);
  });

  it("repairs a secret that someone set, and never records it", async () => {
    const config = {
      AuthenticationConfiguration: {
        AuthenticationType: "OAUTH2" as const,
        SecretArn: "arn:aws:secretsmanager:us-west-2:123456789012:secret:shop",
        OAuth2Properties: {
          OAuth2GrantType: "CLIENT_CREDENTIALS" as const,
          TokenUrl: "https://example.com/token",
        },
      },
    };
    await deploy(config);
    const wanted = structuredClone(connection);
    connection!.ConnectionProperties.JDBC_CONNECTION_URL += `?password=${LEAK}`;
    connection!.AuthenticationConfiguration.OAuth2Properties.TokenUrl = `https://ana:${LEAK}@example.com/token`;
    await deploy(config);
    expect(connection).toEqual(wanted);
    expect(recorded()).toContain("(hidden)");
    expect(recorded()).not.toContain(LEAK);
  });

  it("shows another SECRET_ID, which isn't a secret", async () => {
    const config = { ConnectionProperties: { SECRET_ID: "shop-db" } };
    await deploy(config);
    connection!.ConnectionProperties.SECRET_ID = "other-db";
    await deploy(config);
    expect(connection!.ConnectionProperties.SECRET_ID).toBe("shop-db");
    expect(recorded()).toContain("other-db");
  });

  it("drops the zone of the old subnet", async () => {
    const physical = (SubnetId: string) => ({
      PhysicalConnectionRequirements: {
        SubnetId,
        SecurityGroupIdList: ["sg-1", "sg-2"],
      },
    });
    await deploy(physical("subnet-1"));
    const requirements = connection!.PhysicalConnectionRequirements;
    requirements.AvailabilityZone = "us-west-2a";
    requirements.SecurityGroupIdList.reverse();
    takeWrites();
    await deploy(physical("subnet-1"));
    expect(takeWrites()).toEqual([]);
    await deploy(physical("subnet-2"));
    expect(connection).toMatchObject(physical("subnet-2"));
    expect(
      connection!.PhysicalConnectionRequirements.AvailabilityZone,
    ).toBeUndefined();
  });

  it("waits for a new connection, and fails if Glue can't make it", async () => {
    states = { Status: "IN_PROGRESS", next: ["IN_PROGRESS", "READY"] };
    await deploy();
    expect(connection!.Status).toBe("READY");
    await aws.destroy();
    states = { Status: "FAILED" };
    await expect(deploy()).rejects.toThrow("FAILED");
    await aws.destroy();
    expect(connection).toBeUndefined();
  });

  it.each([
    [{ Password: "plain" }, "must be a credential"],
    [
      {
        ConnectionProperties: {
          JDBC_CONNECTION_URL: "jdbc:x://a/b?password=c",
        },
      },
      "Expected no password",
    ],
    [
      {
        ConnectionProperties: { JDBC_CONNECTION_URL: "jdbc:oracle:thin:a/b@h" },
      },
      "Expected no password",
    ],
    [
      {
        ConnectionProperties: {
          JDBC_CONNECTION_URL: "jdbc:postgresql://a/b?sslpassword=c",
        },
      },
      "Expected no password",
    ],
    [
      {
        ConnectionProperties: {
          JDBC_CONNECTION_URL: "jdbc:sqlserver://a;trustStorePassword=c",
        },
      },
      "Expected no password",
    ],
    [{ ConnectionProperties: { PASSWORD: "plain" } }, "PASSWORD"],
    [
      { AuthenticationConfiguration: { AuthenticationType: "BASIC" } },
      "needs a SecretArn",
    ],
  ])("refuses a secret as text: %o", async (config, text) => {
    await expect(deploy(config)).rejects.toThrow(text);
    expect(connection).toBeUndefined();
  });

  it("takes a URL in which Glue fills in the password", async () => {
    const JDBC_CONNECTION_URL =
      "jdbc:snowflake://a.example.com/?user=${Username}&password=${Password}";
    await deploy({ ConnectionProperties: { JDBC_CONNECTION_URL } });
    expect(connection!.ConnectionProperties).toEqual({ JDBC_CONNECTION_URL });
  });

  it("refuses a credential in another param", async () => {
    await expect(
      aws.deploy(() => {
        const { value } = new sources.Env("password", {
          config: { key: "GLUE_TEST_PASSWORD" },
        }).credentials;
        new GlueConnection("connection", {
          config: { ...jdbc, Description: value as never },
        });
      }),
    ).rejects.toThrow("can't take a credential");
  });
});

describe("GlueTable", () => {
  const columns = [
    { Name: "id", Type: "string" },
    { Name: "total", Type: "bigint" },
  ];
  const storage = (Columns: { Name: string; Type: string }[] = columns) => ({
    StorageDescriptor: { Columns, Location: "s3://shop/orders/" },
  });
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new GlueTable("table", {
        config: {
          CatalogId: ACCOUNT,
          DatabaseName: "sales",
          Name: "orders",
          ...storage(),
          ...config,
        },
      });
    });
  const day = { PartitionKeys: [{ Name: "day", Type: "string" }] };

  it("creates, repairs and deletes a table", async () => {
    const config = { Description: "Orders", ...day };
    await deploy(config);
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateTable"]);
    table!.StorageDescriptor.Columns.reverse();
    await deploy(config);
    expect(table!.StorageDescriptor.Columns).toEqual(columns);
    await aws.destroy();
    expect(table).toBeUndefined();
  });

  it("doesn't take over a table, also after a create without an answer", async () => {
    failures.CreateTable = [lost()];
    await expect(deploy()).rejects.toThrow();
    expect(table).toBeDefined();
    takeWrites();
    await expect(deploy()).rejects.toThrow();
    await aws.destroy().catch(() => {});
    expect(takeWrites()).toEqual([]);
  });

  it("keeps what crawlers and engines add, and removes what config had", async () => {
    await deploy({
      Owner: "ana",
      Parameters: { classification: "csv", old: "1" },
      ...day,
    });
    table!.Parameters.recordCount = "7";
    table!.LastAccessTime = new Date(1_000);
    table!.StorageDescriptor.Compressed = false;
    table!.StorageDescriptor.Columns[0].Parameters = { "field.id": "1" };
    takeWrites();
    await deploy({
      Owner: "ana",
      Parameters: { classification: "csv", old: "1" },
      ...day,
    });
    expect(takeWrites()).toEqual([]);

    await deploy({
      ...storage([...columns, { Name: "city", Type: "string" }]),
      Parameters: { classification: "csv" },
      ...day,
    });
    expect(table).toEqual({
      Name: "orders",
      VersionId: "1",
      Retention: 0,
      LastAccessTime: new Date(1_000),
      StorageDescriptor: {
        Columns: [
          { ...columns[0], Parameters: { "field.id": "1" } },
          columns[1],
          { Name: "city", Type: "string" },
        ],
        Location: "s3://shop/orders/",
        Compressed: false,
      },
      Parameters: { classification: "csv", recordCount: "7" },
      ...day,
    });
  });

  it("sends a schema reference without the columns of the schema", async () => {
    const reference = (SchemaVersionNumber: number) => ({
      StorageDescriptor: {
        SchemaReference: {
          SchemaId: { RegistryName: "shop", SchemaName: "orders" },
          SchemaVersionNumber,
        },
      },
    });
    await deploy(reference(1));
    table!.StorageDescriptor.Columns = columns;
    await deploy(reference(2));
    expect(table).toMatchObject(reference(2));
    expect(table!.StorageDescriptor.Columns).toBeUndefined();
  });

  it.each([
    [
      "SchemaReference",
      { SchemaId: { RegistryName: "shop", SchemaName: "orders" } },
      { SchemaVersionNumber: 3 },
    ],
    [
      "SkewedInfo",
      { SkewedColumnNames: ["id"] },
      { SkewedColumnValues: ["1"] },
    ],
  ])("removes a whole %s", async (name, settings, added) => {
    const { StorageDescriptor } = storage();
    await deploy({
      StorageDescriptor: { ...StorageDescriptor, [name]: settings },
    });
    Object.assign(table!.StorageDescriptor[name], added);
    await deploy();
    expect(table!.StorageDescriptor).toEqual(StorageDescriptor);
  });

  describe("of Iceberg", () => {
    const state = (file: number) => ({
      table_type: "ICEBERG",
      metadata_location: `s3://shop/orders/metadata/${file}.json`,
    });

    it("never moves the table back to an older commit", async () => {
      await deploy({ Parameters: state(1) });
      table!.Parameters = state(2);
      takeWrites();
      await deploy({ Parameters: state(1) });
      expect(takeWrites()).toEqual([]);
      await deploy({ Parameters: state(1), Description: "Orders" });
      expect(table).toMatchObject({
        Description: "Orders",
        Parameters: state(2),
      });
      await deploy({ Description: "Orders" });
      expect(table!.Parameters).toEqual(state(2));
    });

    it("refuses another metadata file", async () => {
      await deploy({ Parameters: state(1) });
      takeWrites();
      await expect(deploy({ Parameters: state(3) })).rejects.toThrow(
        "would undo the commits",
      );
      expect(takeWrites()).toEqual([]);
    });

    it("fails if the table gets a commit during the update", async () => {
      await deploy({ Parameters: state(1) });
      meanwhile = () =>
        Object.assign(table!, { Parameters: state(2), VersionId: "5" });
      await expect(
        deploy({ Parameters: state(1), Description: "Orders" }),
      ).rejects.toThrow("ConcurrentModificationException");
      expect(table!.Parameters).toEqual(state(2));
    });

    it("leaves a change of the columns to a query", async () => {
      await deploy({ Parameters: state(1) });
      const more = [...columns, { Name: "city", Type: "string" }];
      takeWrites();
      await expect(
        deploy({ Parameters: state(1), ...storage(more) }),
      ).rejects.toThrow("ALTER TABLE");
      expect(takeWrites()).toEqual([]);
      table!.StorageDescriptor.Columns = more;
      await deploy({ Parameters: state(1), ...storage(more) });
      await deploy({ Parameters: state(1), ...storage(more) });
      expect(table!.StorageDescriptor.Columns).toEqual(more);
    });
  });

  it.each([
    [{ PartitionKeys: [{ Name: "month" }] }, "no longer match"],
    [{ PartitionKeys: undefined }, "no longer match"],
    [{ StorageDescriptor: undefined }, "couldn't read the table"],
    [{ Name: "other" }, "Cannot replace"],
    [
      {
        TargetTable: { CatalogId: ACCOUNT, DatabaseName: "a", Name: "b" },
      },
      "resource link",
    ],
    [
      {
        OpenTableFormatInput: { IcebergInput: { MetadataOperation: "CREATE" } },
      },
      "only when it creates",
    ],
  ])("refuses a change that loses data: %o", async (changes, text) => {
    await deploy(day);
    takeWrites();
    await expect(deploy({ ...day, ...changes })).rejects.toThrow(text);
    expect(takeWrites()).toEqual([]);
  });

  it("leaves a federated table alone", async () => {
    await deploy();
    table!.FederatedTable = { Identifier: "x" };
    takeWrites();
    await expect(deploy({ Description: "x" })).rejects.toThrow("federated");
    await expect(aws.destroy()).rejects.toThrow("could also remove its data");
    expect(takeWrites()).toEqual([]);
  });

  it("refuses a secret, and hides the parameters of others", async () => {
    await expect(
      deploy({ Parameters: { "kafka.password": "abc" } }),
    ).rejects.toThrow("Expected no secrets");
    await deploy();
    table!.Parameters = { theirs: "someone-elses-secret" };
    failures.RefuseTable = [
      refusal("InvalidInputException", 400, "Bad value someone-elses-secret"),
    ];
    const error = await deploy({ Description: "x" }).catch((e) => e);
    expect(String(error.message)).toContain("Bad value");
    expect(String(error.message)).not.toContain("someone-elses-secret");
  });

  const url = `jdbc:mysql://h:1/shop?password=${LEAK}`;
  it.each<[string, (live: Entry) => void]>([
    ["a parameter", (live) => (live.Parameters.source = url)],
    [
      "a parameter for the ARN of a secret",
      (live) => (live.Parameters["secret.arn"] = LEAK),
    ],
    ["the location", (live) => (live.StorageDescriptor.Location = url)],
    [
      "a parameter of the format",
      (live) => (live.StorageDescriptor.SerdeInfo.Parameters.source = url),
    ],
    [
      "a parameter of a column",
      (live) => (live.StorageDescriptor.Columns[0].Parameters.source = url),
    ],
    [
      "a new column",
      (live) =>
        live.StorageDescriptor.Columns.push({
          Name: "new",
          Parameters: { any: LEAK },
        }),
    ],
    [
      "a column next to a new one",
      (live) => {
        live.StorageDescriptor.Columns[1].Parameters = { any: LEAK };
        live.StorageDescriptor.Columns.push({ Name: "new" });
      },
    ],
  ])("never records a secret that someone set in %s", async (_, change) => {
    const Parameters = { source: "s3://shop/a" };
    const config = {
      Parameters: {
        ...Parameters,
        "secret.arn": "arn:aws:secretsmanager:us-west-2:123456789012:secret:a",
      },
      StorageDescriptor: {
        Columns: [{ ...columns[0]!, Parameters }, columns[1]!],
        Location: "s3://shop/orders/",
        SerdeInfo: { Parameters },
      },
    };
    await deploy(config);
    change(table!);
    takeWrites();
    await deploy(config);
    expect(takeWrites()).toEqual(["UpdateTable"]);
    expect(recorded()).not.toContain(LEAK);
    await deploy(config);
    expect(takeWrites()).toEqual([]);
  });

  it.each<[string, (live: Entry) => void]>([
    [
      "the format",
      (live) =>
        (live.StorageDescriptor.SerdeInfo = { Parameters: { password: LEAK } }),
    ],
    [
      "the storage",
      (live) => (live.StorageDescriptor.Parameters = { any: LEAK }),
    ],
    [
      "a column",
      (live) => (live.StorageDescriptor.Columns[0].Parameters = { any: LEAK }),
    ],
    [
      "a partition key",
      (live) => (live.PartitionKeys[0].Parameters = { any: LEAK }),
    ],
  ])("hides the live parameters of %s from errors", async (_, change) => {
    await deploy(day);
    change(table!);
    await refusedWith("RefuseTable", () =>
      deploy({ ...day, Description: "x" }),
    );
    await deploy({ ...day, Description: "x" });
    expect(JSON.stringify(table)).toContain(LEAK);
  });
});
