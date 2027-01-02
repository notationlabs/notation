import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AppSyncAccessKey,
  AppSyncDomainNameApiAssociation,
  AppSyncGraphqlSchema,
  AppSyncSourceApiAssociation,
} from "src/resources/appsync";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { AppSyncClient } = createRequire(
  require.resolve("@notation/blueprints-aws-appsync"),
)("@aws-sdk/client-appsync");

const HOUR = 3600;
const EXPIRES = 500_000 * HOUR;
/** What every key of the fake has in it. */
const SECRET = "da2-topsecret";

type Api = { schema?: string; status: string; details?: string };
type Key = { id: string; expires: number; description?: string };
type Association = {
  id: string;
  source: string;
  description?: string;
  config: { mergeType: string };
  status: string;
  detail?: string;
  merged?: Date;
};

let apis: Map<string, Api>;
let keys: Key[];
let domains: Map<string, { apiId: string; status: string; detail?: string }>;
let associations: Association[];
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;
/** How many of the next reads still find AppSync at work. */
let busy: number;
/** What AppSync says about the next things that it refuses while it works. */
let refusals: string[];
let count: number;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const missing = () => refusal("NotFoundException", 404);
const unavailable = () => refusal("InternalFailureException", 500);
const api = (apiId: string) => {
  const live = apis.get(apiId);
  if (!live) throw missing();
  return live;
};
const key = (input: any) => {
  const live = keys.find(({ id }) => id === input.id);
  if (!live) throw missing();
  return live;
};
const association = (input: any) => {
  const live = associations.find(({ id }) => id === input.associationId);
  if (!live) throw missing();
  return live;
};
const merge = (live: Association) => {
  busy = 2;
  live.detail = refusals.shift();
  live.status = live.detail ? "MERGE_FAILED" : "MERGE_SUCCESS";
  if (!live.detail) live.merged = new Date();
};
const describeAssociation = (live: Association, status = live.status) => ({
  sourceApiAssociation: {
    associationId: live.id,
    associationArn: `arn:aws:appsync:us-west-2:123456789012:apis/merged/sourceApiAssociations/${live.id}`,
    description: live.description,
    sourceApiAssociationConfig: live.config,
    sourceApiAssociationStatus: status,
    sourceApiAssociationStatusDetail: live.detail,
    lastSuccessfulMergeDate: live.merged,
  },
});

const aws = useFakeAws({
  client: AppSyncClient,
  classes: [
    AppSyncAccessKey,
    AppSyncDomainNameApiAssociation,
    AppSyncGraphqlSchema,
    AppSyncSourceApiAssociation,
  ],
  answers: {
    StartSchemaCreation(input) {
      shift(failures, "StartSchemaCreation");
      const live = api(input.apiId);
      live.details = refusals.shift();
      live.status = live.details ? "FAILED" : "SUCCESS";
      if (!live.details) {
        live.schema = new TextDecoder().decode(input.definition);
      }
      busy = 2;
      shift(lost, "StartSchemaCreation");
      return { status: "PROCESSING" };
    },
    GetSchemaCreationStatus(input) {
      const { status, details } = api(input.apiId);
      return busy-- > 0 ? { status: "PROCESSING" } : { status, details };
    },

    CreateApiKey(input) {
      shift(failures, "CreateApiKey");
      const { apiId, ...rest } = input;
      const live = { ...rest, id: `${SECRET}${++count}` };
      keys.push(live);
      shift(lost, "CreateApiKey");
      return { apiKey: live };
    },
    // One key on each page.
    ListApiKeys(input) {
      api(input.apiId);
      const page = Number(input.nextToken ?? 0);
      return {
        apiKeys: keys.slice(page, page + 1),
        nextToken: page + 1 < keys.length ? String(page + 1) : undefined,
      };
    },
    UpdateApiKey(input) {
      shift(failures, "UpdateApiKey");
      const live = key(input);
      live.expires = input.expires;
      // As AppSync does, this keeps a description that the request leaves out.
      live.description = input.description ?? live.description;
    },
    DeleteApiKey(input) {
      shift(failures, "DeleteApiKey");
      keys.splice(keys.indexOf(key(input)), 1);
    },

    AssociateApi(input) {
      shift(failures, "AssociateApi");
      if (busy > 0) throw refusal("ConcurrentModificationException", 409);
      const detail = refusals.shift();
      domains.set(input.domainName, {
        apiId: input.apiId,
        status: detail ? "FAILED" : "SUCCESS",
        detail,
      });
      busy = 2;
      shift(lost, "AssociateApi");
    },
    GetApiAssociation(input) {
      const live = domains.get(input.domainName);
      if (!live) throw missing();
      return {
        apiAssociation: {
          domainName: input.domainName,
          apiId: live.apiId,
          associationStatus: busy-- > 0 ? "PROCESSING" : live.status,
          deploymentDetail: live.detail,
        },
      };
    },
    DisassociateApi: (input) => void domains.delete(input.domainName),

    ListSourceApiAssociations: () => ({
      sourceApiAssociationSummaries: associations.map(({ id, source }) => ({
        associationId: id,
        sourceApiId: source,
        sourceApiArn: `arn:aws:appsync:us-west-2:123456789012:apis/${source}`,
      })),
    }),
    AssociateSourceGraphqlApi(input) {
      shift(failures, "AssociateSourceGraphqlApi");
      const live: Association = {
        id: `association-${++count}`,
        source: input.sourceApiIdentifier,
        description: input.description,
        config: input.sourceApiAssociationConfig,
        status: "",
      };
      merge(live);
      associations.push(live);
      shift(lost, "AssociateSourceGraphqlApi");
      return describeAssociation(live, "MERGE_SCHEDULED");
    },
    GetSourceApiAssociation(input) {
      const live = association(input);
      if (live.status === "DELETION_SCHEDULED") {
        if (busy-- > 0) return describeAssociation(live);
        associations.splice(associations.indexOf(live), 1);
        throw missing();
      }
      return describeAssociation(
        live,
        busy-- > 0 ? "MERGE_IN_PROGRESS" : live.status,
      );
    },
    UpdateSourceApiAssociation(input) {
      const live = association(input);
      live.description = input.description;
      live.config = input.sourceApiAssociationConfig;
    },
    StartSchemaMerge: (input) => merge(association(input)),
    DisassociateSourceGraphqlApi(input) {
      const live = association(input);
      live.detail = refusals.shift();
      live.status = live.detail ? "DELETION_FAILED" : "DELETION_SCHEDULED";
      busy = 2;
    },
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};

beforeEach(() => {
  apis = new Map([
    ["api", { status: "NOT_APPLICABLE" }],
    ["other", { status: "NOT_APPLICABLE" }],
  ]);
  keys = [];
  domains = new Map();
  associations = [];
  failures = {};
  lost = {};
  busy = 0;
  refusals = [];
  count = 0;
});

describe("AppSyncGraphqlSchema", () => {
  const FIRST = "type Query { a: Int }";
  const SECOND = "type Query { a: Int b: Int }";
  const deploy = (Definition: string, config: object = {}) =>
    aws.deploy(() => {
      new AppSyncGraphqlSchema("schema", {
        config: { ApiId: "api", Definition, ...config },
      });
    });
  const live = () => apis.get("api")!;

  it("waits for AppSync, and sends a schema only when it changes", async () => {
    await deploy(FIRST);
    expect(live().schema).toBe(FIRST);
    await deploy(FIRST);
    expect(takeWrites()).toEqual(["StartSchemaCreation"]);
    await deploy(FIRST, { OverwriteExisting: true });
    expect(takeWrites()).toEqual([]);
    await deploy(SECOND);
    expect(live().schema).toBe(SECOND);
    expect(takeWrites()).toEqual(["StartSchemaCreation"]);

    await aws.destroy();
    expect(live().schema).toBe(SECOND);
    expect(takeWrites()).toEqual([]);
  });

  it("replaces a schema that it didn't send only if config says so", async () => {
    live().status = "SUCCESS";
    live().schema = "theirs";
    await expect(deploy(FIRST)).rejects.toThrow("already has a schema");
    expect(live().schema).toBe("theirs");
    await deploy(FIRST, { OverwriteExisting: true });
    expect(live().schema).toBe(FIRST);
  });

  it("fails for a schema that AppSync refuses, and sends the next one", async () => {
    refusals = ["Unknown type Foo"];
    await expect(deploy("type Query { a: Foo }")).rejects.toThrow(
      "AppSync refused the schema of the API api: Unknown type Foo.",
    );
    await deploy(FIRST);
    expect(live().schema).toBe(FIRST);

    refusals = ["Unknown type Bar"];
    await expect(deploy("type Query { a: Bar }")).rejects.toThrow(
      "Unknown type Bar",
    );
    await deploy(FIRST);
    expect(live().status).toBe("SUCCESS");
  });

  it("sends a schema again that AppSync refused since", async () => {
    await deploy(FIRST);
    live().status = "FAILED";
    takeWrites();
    await deploy(FIRST);
    expect(takeWrites()).toEqual(["StartSchemaCreation"]);
    expect(live().status).toBe("SUCCESS");
  });

  it("sends the schema again after a lost answer", async () => {
    lost.StartSchemaCreation = [unavailable()];
    await deploy(FIRST);
    expect(takeWrites()).toEqual([
      "StartSchemaCreation",
      "StartSchemaCreation",
    ]);
    await deploy(FIRST);
    expect(takeWrites()).toEqual([]);
  });

  it("moves to another API, and refuses any other replacement", async () => {
    await deploy(FIRST);
    await deploy(FIRST, { ApiId: "other" });
    expect(apis.get("other")!.schema).toBe(FIRST);
    expect(live().schema).toBe(FIRST);

    const config = { ApiId: "api", Definition: FIRST };
    expect(
      AppSyncGraphqlSchema.rejectChange!(config, config, {
        replace: true,
        requested: true,
      }),
    ).toMatch("can't delete a schema");
  });

  it("refuses a schema that is empty or too large", async () => {
    await expect(deploy(" ")).rejects.toThrow("Expected a schema");
    await expect(deploy("é".repeat(600_000))).rejects.toThrow("at most 1 MB");
  });
});

describe("AppSyncAccessKey", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new AppSyncAccessKey("key", {
        config: { ApiId: "api", Expires: EXPIRES, ...config },
      });
    });
  const stored = () =>
    readdirSync(aws.dir)
      .map((file) => readFileSync(join(aws.dir, file), "latin1"))
      .join();

  it("finds its key by the hash, and never stores the key", async () => {
    keys = [{ id: "da2-theirs", expires: EXPIRES }];
    await deploy({ Description: "The app" });
    const [, { id }] = keys as [Key, Key];
    await deploy({ Description: "The app" });
    expect(takeWrites()).toEqual(["CreateApiKey"]);

    await deploy({ Description: "The app", Expires: EXPIRES + HOUR });
    expect(keys[1]).toEqual({
      id,
      expires: EXPIRES + HOUR,
      description: "The app",
    });
    // Someone else changed it.
    keys[1]!.expires = EXPIRES;
    await deploy({ Description: "The app", Expires: EXPIRES + HOUR });
    expect(keys[1]!.expires).toBe(EXPIRES + HOUR);

    const hash = createHash("sha256").update(id).digest("hex");
    expect(stored()).toContain(hash);
    expect(stored()).not.toContain(SECRET);
    expect(JSON.stringify(aws.events)).not.toContain(SECRET);

    await aws.destroy();
    expect(keys).toEqual([{ id: "da2-theirs", expires: EXPIRES }]);
  });

  it("gives the same key to another resource again", async () => {
    const resource: any = new AppSyncAccessKey("key", {
      config: { ApiId: "api", Expires: EXPIRES },
    });
    const { KeyHash, KeyValue } = await resource.create({
      ApiId: "api",
      Expires: EXPIRES,
    });
    await expect(
      resource.rotate.KeyValue({ ApiId: "api", KeyHash }),
    ).resolves.toBe(KeyValue);
    expect(keys).toHaveLength(1);
  });

  it("keeps a description that config never had, and removes its own", async () => {
    await deploy();
    keys[0]!.description = "theirs";
    await deploy();
    expect(takeWrites()).toEqual(["CreateApiKey"]);
    await deploy({ Expires: EXPIRES + HOUR });
    expect(keys[0]!.description).toBe("theirs");

    await deploy({ Expires: EXPIRES + HOUR, Description: "The app" });
    await deploy({ Expires: EXPIRES + HOUR });
    expect(keys[0]!.description).toBe("");
  });

  it("makes another key if someone deleted it", async () => {
    await deploy();
    keys = [];
    await deploy();
    expect(keys).toHaveLength(1);
    keys = [];
    await aws.destroy();
  });

  it("doesn't print the key that is in an error", async () => {
    await deploy();
    for (const call of ["UpdateApiKey", "DeleteApiKey"]) {
      failures[call] = [
        refusal("BadRequestException", 400, `Bad key ${keys[0]!.id}!`),
      ];
    }
    const errors = [
      await deploy({ Expires: EXPIRES + HOUR }).catch((error) => error),
      await aws.destroy().catch((error) => error),
    ];
    for (const error of errors) {
      expect(error.message).toContain("Bad key (the key)!");
    }
    expect(JSON.stringify(aws.events)).not.toContain(SECRET);
    expect(stored()).not.toContain(SECRET);
  });

  it("says that a lost answer can leave a key", async () => {
    lost.CreateApiKey = [unavailable()];
    await expect(deploy()).rejects.toThrow(
      "AppSync may have made a key for the API api that Notation doesn't know",
    );
  });

  it("refuses a replacement", async () => {
    await deploy();
    await expect(deploy({ ApiId: "other" })).rejects.toThrow(
      "would lock out every client",
    );
    expect(
      AppSyncAccessKey.rejectChange!({}, undefined, { replace: false }),
    ).toBe(undefined);
    expect(keys).toHaveLength(1);
  });

  it("refuses an expiry that AppSync would change", async () => {
    await expect(deploy({ Expires: EXPIRES + 1 })).rejects.toThrow(
      "Expected a full hour",
    );
    await expect(deploy({ Expires: EXPIRES * 1000 })).rejects.toThrow(
      "looks like milliseconds",
    );
  });
});

describe("AppSyncDomainNameApiAssociation", () => {
  const DomainName = "graphql.example.com";
  const deploy = (ApiId = "api") =>
    aws.deploy(() => {
      new AppSyncDomainNameApiAssociation("domain", {
        config: { DomainName, ApiId },
      });
    });
  const live = () => domains.get(DomainName);

  it("connects another API in place", async () => {
    await deploy();
    await deploy();
    expect(takeWrites()).toEqual(["AssociateApi"]);
    await deploy("other");
    expect(live()!.apiId).toBe("other");
    // Someone else changed it.
    live()!.apiId = "theirs";
    await deploy("other");
    expect(live()!.apiId).toBe("other");
    await aws.destroy();
    expect(live()).toBeUndefined();
  });

  it("connects the API again after a failure", async () => {
    refusals = ["The API is private"];
    await expect(deploy()).rejects.toThrow("The API is private.");
    await deploy();
    expect(live()).toMatchObject({ apiId: "api", status: "SUCCESS" });

    refusals = ["The API is private"];
    await expect(deploy("other")).rejects.toThrow("The API is private.");
    await deploy("api");
    expect(live()).toMatchObject({ apiId: "api", status: "SUCCESS" });
  });

  it("doesn't take over a domain name", async () => {
    domains.set(DomainName, { apiId: "api", status: "SUCCESS" });
    await expect(deploy()).rejects.toThrow("is already connected to the API");
    await aws.destroy();
    expect(live()).toBeDefined();
    expect(takeWrites()).toEqual([]);
  });

  it("finishes after a lost answer", async () => {
    lost.AssociateApi = [unavailable()];
    await deploy();
    expect(takeWrites()).toEqual(["AssociateApi"]);
    await aws.destroy();
    expect(live()).toBeUndefined();
  });

  it("accepts that the domain name is gone", async () => {
    await deploy();
    domains.clear();
    await aws.destroy();
    expect(takeWrites()).toEqual(["AssociateApi"]);
  });
});

describe("AppSyncSourceApiAssociation", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new AppSyncSourceApiAssociation("orders", {
        config: {
          MergedApiIdentifier: "merged",
          SourceApiIdentifier: "orders",
          ...config,
        },
      });
    });
  const auto = { SourceApiAssociationConfig: { mergeType: "AUTO_MERGE" } };

  it("waits for the merge, and changes the association in place", async () => {
    await deploy({ Description: "Orders" });
    await deploy({ Description: "Orders" });
    expect(takeWrites()).toEqual(["AssociateSourceGraphqlApi"]);
    expect(associations[0]).toMatchObject({
      description: "Orders",
      config: { mergeType: "MANUAL_MERGE" },
    });

    await deploy({ Description: "All orders", ...auto });
    expect(associations[0]).toMatchObject({
      description: "All orders",
      config: { mergeType: "AUTO_MERGE" },
    });
    await expect(deploy(auto)).rejects.toThrow("how to remove the Description");

    await aws.destroy();
    expect(associations).toEqual([]);
  });

  it("sends a description back that config doesn't have", async () => {
    await deploy();
    associations[0]!.description = "theirs";
    await deploy(auto);
    expect(associations[0]!.description).toBe("theirs");
  });

  it("merges again after the first merge failed", async () => {
    refusals = ["Conflict in type Order", "Conflict in type Item"];
    await expect(deploy()).rejects.toThrow("Conflict in type Order.");
    expect(associations).toHaveLength(1);
    await expect(deploy()).rejects.toThrow("Conflict in type Item.");
    await deploy();
    expect(associations).toHaveLength(1);
    expect(associations[0]!.status).toBe("MERGE_SUCCESS");
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
  });

  it("leaves a later merge that failed to AppSync", async () => {
    await deploy();
    associations[0]!.status = "MERGE_FAILED";
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
  });

  it("refuses a source API that the merged API has", async () => {
    await deploy();
    const arn = "arn:aws:appsync:us-west-2:123456789012:apis/orders";
    for (const SourceApiIdentifier of ["orders", arn]) {
      await expect(
        aws.deploy(() => {
          new AppSyncSourceApiAssociation("again", {
            config: { MergedApiIdentifier: "merged", SourceApiIdentifier },
          });
        }),
      ).rejects.toThrow("already has the source API");
    }
  });

  it("doesn't take over the one of a lost answer", async () => {
    lost.AssociateSourceGraphqlApi = [unavailable()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow(
      "it may have made the association association-1",
    );
    expect(associations).toHaveLength(1);
  });

  it("fails if AppSync can't delete the association", async () => {
    await deploy();
    refusals = ["A type is in use"];
    await expect(aws.destroy()).rejects.toThrow("A type is in use.");
    await aws.destroy();
    expect(associations).toEqual([]);
  });

  it("refuses the ARN of a merged API", async () => {
    await expect(
      deploy({ MergedApiIdentifier: "arn:aws:appsync:us-west-2:1:apis/a" }),
    ).rejects.toThrow("not its ARN");
  });
});
