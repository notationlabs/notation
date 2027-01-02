import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AthenaCapacityReservation,
  AthenaWorkGroup,
} from "src/resources/athena";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { AthenaClient } = createRequire(
  require.resolve("@notation/blueprints-aws-athena"),
)("@aws-sdk/client-athena");

type Entry = Record<string, any>;
let groups: Map<string, Entry>;
let reservations: Map<string, Entry>;
let tags: Map<string, Record<string, string>>;
/** The errors that the next calls throw after they took effect, by name. */
let failures: Record<string, Error[]>;

const invalid = (message: string) =>
  refusal("InvalidRequestException", 400, message);
const group = (name: string) => {
  const found = groups.get(name);
  if (!found) throw invalid("WorkGroup is not found.");
  return found;
};
const reservation = (name: string) => {
  const found = reservations.get(name);
  if (!found) throw invalid(`Reservation with name ${name} not found`);
  return found;
};
const failAfter = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const defined = (input: Entry = {}) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const arn = (kind: string, name: string) =>
  `arn:aws:athena:us-west-2:123456789012:${kind}/${name}`;
const pairs = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));

const aws = useFakeAws({
  client: AthenaClient,
  classes: [AthenaWorkGroup, AthenaCapacityReservation],
  answers: {
    GetWorkGroup: ({ WorkGroup }) => ({ WorkGroup: group(WorkGroup) }),
    CreateWorkGroup({ Name, Description, Configuration, Tags }) {
      if (groups.has(Name)) throw invalid("WorkGroup is already created");
      groups.set(Name, {
        Name,
        Description,
        State: "ENABLED",
        Configuration: {
          EnforceWorkGroupConfiguration: true,
          PublishCloudWatchMetricsEnabled: false,
          EngineVersion: {
            SelectedEngineVersion: "AUTO",
            EffectiveEngineVersion: "Athena engine version 3",
          },
          ...defined(Configuration),
        },
      });
      tags.set(arn("workgroup", Name), pairs(Tags));
      failAfter("CreateWorkGroup");
    },
    // Keeps what the request leaves out, and applies the flags that remove.
    UpdateWorkGroup({ WorkGroup, Description, State, ConfigurationUpdates }) {
      const live = group(WorkGroup);
      const refused = failures.RefuseUpdate?.shift();
      if (refused) throw refused;
      Object.assign(live, defined({ Description, State }));
      const {
        ResultConfigurationUpdates: results = {},
        ManagedQueryResultsConfigurationUpdates: managed,
        ...rest
      } = ConfigurationUpdates ?? {};
      const merge = (target: Entry, updates: Entry) => {
        for (const [name, value] of Object.entries(defined(updates))) {
          if (name.startsWith("Remove")) delete target[name.slice(6)];
          else target[name] = value;
        }
        return target;
      };
      merge(live.Configuration, rest);
      if (Object.keys(results).length > 0) {
        live.Configuration.ResultConfiguration = merge(
          live.Configuration.ResultConfiguration ?? {},
          results,
        );
      }
      if (managed) {
        live.Configuration.ManagedQueryResultsConfiguration = merge(
          live.Configuration.ManagedQueryResultsConfiguration ?? {},
          managed,
        );
      }
      failAfter("UpdateWorkGroup");
    },
    DeleteWorkGroup({ WorkGroup, RecursiveDeleteOption }) {
      if (groups.get(WorkGroup)?.queries && !RecursiveDeleteOption) {
        throw invalid(`WorkGroup ${WorkGroup} is not empty`);
      }
      groups.delete(WorkGroup);
    },
    GetCapacityReservation({ Name }) {
      const live = reservation(Name);
      const answer = structuredClone(live);
      // Each read brings the reservation closer to its next status.
      const next = live.next?.shift();
      if (next) Object.assign(live, next);
      return { CapacityReservation: answer };
    },
    CreateCapacityReservation({ Name, TargetDpus, Tags }) {
      reservations.set(Name, {
        Name,
        TargetDpus,
        Status: "PENDING",
        next: [{}, { Status: created }],
      });
      tags.set(arn("capacity-reservation", Name), pairs(Tags));
      failAfter("CreateCapacityReservation");
    },
    UpdateCapacityReservation({ Name, TargetDpus }) {
      Object.assign(reservation(Name), {
        TargetDpus,
        Status: "UPDATE_PENDING",
        next: [{}, { Status: "ACTIVE", LastAllocation: allocation }],
      });
    },
    CancelCapacityReservation({ Name }) {
      Object.assign(reservation(Name), {
        Status: "CANCELLING",
        next: [{}, { Status: "CANCELLED" }],
      });
    },
    DeleteCapacityReservation: ({ Name }) => void reservations.delete(Name),
    ListTagsForResource: ({ ResourceARN }) => ({
      Tags: Object.entries(tags.get(ResourceARN) ?? {}).map(([Key, Value]) => ({
        Key,
        Value,
      })),
    }),
    TagResource: ({ ResourceARN, Tags }) =>
      void Object.assign(tags.get(ResourceARN)!, pairs(Tags)),
    UntagResource({ ResourceARN, TagKeys }) {
      for (const key of TagKeys) delete tags.get(ResourceARN)![key];
    },
  },
});
let allocation: Entry;
/** The status that a new reservation gets. */
let created: string;

/** Returns the calls that changed something since the last time. */
const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const lastInput = (name: string) =>
  aws.calls.filter(([call]) => call === name).at(-1)?.[1];

beforeEach(() => {
  groups = new Map();
  reservations = new Map();
  tags = new Map();
  failures = {};
  created = "ACTIVE";
  allocation = { Status: "SUCCEEDED", RequestTime: new Date(2_000) };
});

describe("AthenaWorkGroup", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new AthenaWorkGroup("group", { config: { Name: "shop", ...config } });
    });
  const live = () => groups.get("shop")!;

  it("creates a workgroup, repairs drift and deletes it", async () => {
    const config = {
      Description: "Shop",
      BytesScannedCutoffPerQuery: 10_000_000,
      EngineVersion: { SelectedEngineVersion: "AUTO" },
      Tags: { team: "shop" },
    };
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateWorkGroup"]);
    await deploy(config);
    expect(takeWrites()).toEqual([]);

    live().Configuration.BytesScannedCutoffPerQuery = 20_000_000;
    tags.set(arn("workgroup", "shop"), { extra: "1" });
    await deploy(config);
    expect(live().Configuration.BytesScannedCutoffPerQuery).toBe(10_000_000);
    expect(tags.get(arn("workgroup", "shop"))).toEqual({ team: "shop" });

    await aws.destroy();
    expect(groups.size).toBe(0);
  });

  it("leaves a setting alone that config never had", async () => {
    await deploy({ Description: "Shop" });
    live().State = "DISABLED";
    live().Configuration.RequesterPaysEnabled = true;
    await deploy({ Description: "Shops" });
    expect(live()).toMatchObject({
      Description: "Shops",
      State: "DISABLED",
      Configuration: { RequesterPaysEnabled: true },
    });
    expect(lastInput("UpdateWorkGroup")).toEqual({
      WorkGroup: "shop",
      Description: "Shops",
    });
  });

  it("removes what the last deploy set, and only that", async () => {
    await deploy({
      Description: "Shop",
      BytesScannedCutoffPerQuery: 10_000_000,
      EnforceWorkGroupConfiguration: false,
      PublishCloudWatchMetricsEnabled: true,
      ResultConfiguration: {
        OutputLocation: "s3://shop/results/",
        EncryptionConfiguration: { EncryptionOption: "SSE_S3" },
      },
      CustomerContentEncryptionConfiguration: { KmsKey: "arn:key" },
    });
    live().Configuration.ResultConfiguration.ExpectedBucketOwner = "1";
    await deploy({
      ResultConfiguration: { OutputLocation: "s3://shop/results/" },
    });
    expect(live()).toMatchObject({
      Description: "",
      Configuration: {
        EnforceWorkGroupConfiguration: true,
        PublishCloudWatchMetricsEnabled: false,
        ResultConfiguration: {
          OutputLocation: "s3://shop/results/",
          ExpectedBucketOwner: "1",
        },
      },
    });
    const { Configuration } = live();
    expect(Configuration.BytesScannedCutoffPerQuery).toBeUndefined();
    expect(Configuration.CustomerContentEncryptionConfiguration).toBe(
      undefined,
    );
    expect(Configuration.ResultConfiguration.EncryptionConfiguration).toBe(
      undefined,
    );
    takeWrites();
    await deploy({
      ResultConfiguration: { OutputLocation: "s3://shop/results/" },
    });
    expect(takeWrites()).toEqual([]);
  });

  it("turns off managed query results, and their key", async () => {
    const EncryptionConfiguration = { KmsKey: "arn:key" };
    await deploy({
      ManagedQueryResultsConfiguration: {
        Enabled: true,
        EncryptionConfiguration,
      },
    });
    await deploy();
    expect(live().Configuration.ManagedQueryResultsConfiguration).toEqual({
      Enabled: false,
    });
  });

  it.each([
    ["ExecutionRole", "arn:role"],
    [
      "MonitoringConfiguration",
      { ManagedLoggingConfiguration: { Enabled: true } },
    ],
    [
      "QueryResultsS3AccessGrantsConfiguration",
      { EnableS3AccessGrants: true, AuthenticationType: "DIRECTORY_IDENTITY" },
    ],
    ["EngineConfiguration", { MaxConcurrentDpus: 20 }],
  ])("refuses to remove %s", async (name, value) => {
    await deploy({ [name]: value });
    takeWrites();
    await expect(deploy()).rejects.toThrow("can't confirm that Athena removes");
    expect(takeWrites()).toEqual([]);
  });

  it("keeps the log settings that someone else set", async () => {
    const monitoring = (Enabled: boolean) => ({
      MonitoringConfiguration: { S3LoggingConfiguration: { Enabled } },
    });
    await deploy(monitoring(true));
    const { MonitoringConfiguration } = live().Configuration;
    MonitoringConfiguration.S3LoggingConfiguration.LogLocation = "s3://logs/";
    MonitoringConfiguration.ManagedLoggingConfiguration = { Enabled: true };
    await deploy(monitoring(false));
    expect(live().Configuration.MonitoringConfiguration).toEqual({
      S3LoggingConfiguration: { Enabled: false, LogLocation: "s3://logs/" },
      ManagedLoggingConfiguration: { Enabled: true },
    });
  });

  describe("with engine properties of someone else", () => {
    const SECRET = "someone-elses-secret-value";
    const theirs = {
      Name: "spark-defaults",
      Properties: { "spark.hadoop.fs.s3a.secret.key": SECRET },
    };
    const engine = (max: string) => ({
      EngineConfiguration: {
        Classifications: [
          {
            Name: "athena-query-engine-properties" as const,
            Properties: { "max-dpu-count": max },
          },
        ],
      },
    });
    const everything = () =>
      [
        JSON.stringify(aws.events),
        ...readdirSync(aws.dir).map((file) =>
          readFileSync(join(aws.dir, file), "latin1"),
        ),
      ].join();

    beforeEach(async () => {
      await deploy(engine("8"));
      live().Configuration.EngineConfiguration.Classifications.push(theirs);
      live().Configuration.EngineConfiguration.AdditionalConfigs = { a: "b" };
    });

    it("sends them back, and keeps them out of the state", async () => {
      await deploy(engine("16"));
      expect(live().Configuration.EngineConfiguration).toEqual({
        AdditionalConfigs: { a: "b" },
        Classifications: [
          ...engine("16").EngineConfiguration.Classifications,
          theirs,
        ],
      });
      await deploy();
      expect(live().Configuration.EngineConfiguration.Classifications).toEqual([
        theirs,
      ]);
      expect(everything()).not.toContain(SECRET);
    });

    it("keeps them out of errors", async () => {
      failures.RefuseUpdate = [invalid(`The value ${SECRET} is wrong`)];
      const error = await deploy(engine("16")).catch((error) => error);
      expect(error).toBeInstanceOf(Error);
      expect(`${error.stack} ${error.cause?.stack}`).not.toContain(SECRET);
      expect(everything()).not.toContain(SECRET);
    });
  });

  it("creates a disabled workgroup, also after an interrupted step", async () => {
    failures.UpdateWorkGroup = [refusal("InternalServerException", 500)];
    await deploy({ State: "DISABLED" });
    expect(live().State).toBe("DISABLED");
    expect(takeWrites()).toEqual([
      "CreateWorkGroup",
      "UpdateWorkGroup",
      "UpdateWorkGroup",
    ]);
  });

  it("enables a workgroup when config no longer disables it", async () => {
    await deploy({ State: "DISABLED" });
    await deploy();
    expect(live().State).toBe("ENABLED");
    expect(lastInput("UpdateWorkGroup")).toEqual({
      WorkGroup: "shop",
      State: "ENABLED",
    });
  });

  it("deletes the new workgroup if Athena refuses to disable it", async () => {
    failures.RefuseUpdate = [invalid("No")];
    await expect(deploy({ State: "DISABLED" })).rejects.toThrow("No");
    expect(groups.size).toBe(0);
    await deploy({ State: "DISABLED" });
    expect(live().State).toBe("DISABLED");
  });

  it("refuses a workgroup that exists, and keeps it", async () => {
    groups.set("shop", { Name: "shop" });
    await expect(deploy()).rejects.toThrow("already has a workgroup named");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
  });

  it("doesn't take over the workgroup of an interrupted create", async () => {
    failures.CreateWorkGroup = [refusal("InternalServerException", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual(["CreateWorkGroup"]);
  });

  it("deletes queries only when config says so", async () => {
    await deploy();
    live().queries = true;
    await expect(aws.destroy()).rejects.toThrow(
      "set RecursiveDeleteOption to true",
    );
    expect(groups.size).toBe(1);
    await deploy({ RecursiveDeleteOption: true });
    await aws.destroy();
    expect(groups.size).toBe(0);
  });

  it("refuses to replace a workgroup", async () => {
    await deploy();
    takeWrites();
    await expect(
      deploy({ IdentityCenterConfiguration: { EnableIdentityCenter: true } }),
    ).rejects.toThrow("only when it creates a workgroup");
    await expect(deploy({ Name: "other" })).rejects.toThrow(
      "Cannot replace an untested resource",
    );
    expect(takeWrites()).toEqual([]);
  });

  it("refuses classifications that can hold secrets", () => {
    expect(
      () =>
        new AthenaWorkGroup("group", {
          config: {
            Name: "shop",
            EngineConfiguration: {
              Classifications: [
                { Name: "spark-defaults", Properties: { a: "b" } } as never,
              ],
            },
          },
        }),
    ).toThrow();
  });
});

describe("AthenaCapacityReservation", () => {
  const deploy = (TargetDpus = 24, config: object = {}) =>
    aws.deploy(() => {
      new AthenaCapacityReservation("capacity", {
        config: { Name: "shop", TargetDpus, ...config },
      });
    });
  const live = () => reservations.get("shop")!;

  it("can be destroyed and created again after a failed create", async () => {
    created = "FAILED";
    await expect(deploy()).rejects.toThrow("FAILED");
    await expect(deploy(28)).rejects.toThrow("FAILED");
    await aws.destroy();
    expect(reservations.size).toBe(0);
    created = "ACTIVE";
    await deploy(28);
    expect(live()).toMatchObject({ Status: "ACTIVE", TargetDpus: 28 });
  });

  it("waits for a new, a resized and a cancelled reservation", async () => {
    await deploy();
    expect(live().Status).toBe("ACTIVE");
    await deploy();
    expect(takeWrites()).toEqual(["CreateCapacityReservation"]);

    await deploy(28, { Tags: { team: "shop" } });
    expect(live()).toMatchObject({ Status: "ACTIVE", TargetDpus: 28 });
    expect(takeWrites()).toEqual(["UpdateCapacityReservation", "TagResource"]);

    await aws.destroy();
    expect(takeWrites()).toEqual([
      "CancelCapacityReservation",
      "DeleteCapacityReservation",
    ]);
    expect(reservations.size).toBe(0);
  });

  it("fails when Athena can't allocate the units of a resize", async () => {
    await deploy();
    allocation = {
      Status: "FAILED",
      StatusMessage: "No capacity",
      RequestTime: new Date(3_000),
    };
    await expect(deploy(28)).rejects.toThrow("No capacity");
  });

  it("ignores the failed allocation from before a resize", async () => {
    await deploy();
    live().LastAllocation = {
      Status: "FAILED",
      RequestTime: new Date(1_000),
    };
    await deploy(28);
    expect(live().TargetDpus).toBe(28);
  });

  it("fails when someone cancelled the reservation", async () => {
    await deploy();
    live().Status = "CANCELLED";
    await expect(deploy()).rejects.toThrow("Someone cancelled");
    // Destroy still frees the name.
    await aws.destroy();
    expect(reservations.size).toBe(0);
  });

  it("explains a name that Athena still keeps", async () => {
    reservations.set("shop", { Name: "shop", Status: "CANCELLED" });
    await expect(deploy()).rejects.toThrow("keeps its name for 45 days");
    expect(aws.writes()).toEqual([]);
  });

  it("refuses a reservation that exists, and keeps it", async () => {
    reservations.set("shop", { Name: "shop", Status: "ACTIVE" });
    await expect(deploy()).rejects.toThrow("already has a capacity");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
  });

  it("doesn't take over the reservation of an interrupted create", async () => {
    failures.CreateCapacityReservation = [
      refusal("InternalServerException", 500),
    ];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual(["CreateCapacityReservation"]);
  });

  it("counts as gone when the reservation is gone", async () => {
    await deploy();
    reservations.clear();
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual([]);
  });
});
