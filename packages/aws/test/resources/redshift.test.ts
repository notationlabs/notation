import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceOperationPendingError } from "@notation/resource";
import {
  RedshiftClusterParameterGroup,
  RedshiftClusterSnapshot,
  RedshiftLogging,
  RedshiftSnapshotCopyConfiguration,
} from "src/resources/redshift";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { RedshiftClient } = createRequire(
  require.resolve("@notation/blueprints-aws-redshift"),
)("@aws-sdk/client-redshift");

type Tags = Record<string, string>;
type Group = { parameters: Record<string, string>; tags: Tags };
type Snapshot = {
  status: string;
  time: string;
  days: number;
  tags: Tags;
  cluster: string;
};
type Cluster = { logging?: any; tables?: any; copy?: any };

let groups: Map<string, Group>;
let snapshots: Map<string, Snapshot>;
let clusters: Map<string, Cluster>;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;
/** The states that the next reads of a snapshot return. */
let states: string[];

const DEFAULTS: Tags = {
  require_ssl: "false",
  search_path: "$user, public",
  wlm_json_configuration: '[{"auto_wlm":true}]',
};

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const list = (tags: Tags) =>
  Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
const pairs = (tags: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(tags.map(({ Key, Value }) => [Key, Value]));
/** The SDK adds `Fault` to the codes that the blueprints have. */
const fault = (code: string, status = 400) => refusal(`${code}Fault`, status);
const found = <T>(map: Map<string, T>, name: string, code: string): T => {
  const live = map.get(name);
  if (!live) throw fault(code, 404);
  return live;
};
const group = (input: any) =>
  found(groups, input.ParameterGroupName, "ClusterParameterGroupNotFound");
const snapshot = (input: any) =>
  found(snapshots, input.SnapshotIdentifier, "ClusterSnapshotNotFound");
const cluster = (input: any) =>
  found(clusters, input.ClusterIdentifier, "ClusterNotFound");
const tagged = (arn: string) =>
  arn.includes(":parametergroup:")
    ? groups.get(arn.split(":").at(-1)!)!.tags
    : snapshots.get(arn.split("/").at(-1)!)!.tags;
const addSnapshot = (name: string, entry: Partial<Snapshot>) => {
  if (snapshots.has(name)) throw fault("ClusterSnapshotAlreadyExists");
  snapshots.set(name, {
    status: "available",
    time: "2027-01-01T03:00:00.000Z",
    days: -1,
    tags: {},
    cluster: "warehouse",
    ...entry,
  });
  states = ["creating", "creating"];
};

const aws = useFakeAws({
  client: RedshiftClient,
  classes: [
    RedshiftClusterParameterGroup,
    RedshiftClusterSnapshot,
    RedshiftLogging,
    RedshiftSnapshotCopyConfiguration,
  ],
  answers: {
    CreateClusterParameterGroup(input) {
      shift(failures, "CreateClusterParameterGroup");
      if (groups.has(input.ParameterGroupName)) {
        throw fault("ClusterParameterGroupAlreadyExists");
      }
      groups.set(input.ParameterGroupName, {
        parameters: {},
        tags: pairs(input.Tags),
      });
      shift(lost, "CreateClusterParameterGroup");
    },
    DescribeClusterParameterGroups: (input) => ({
      ParameterGroups: [
        {
          ParameterGroupName: input.ParameterGroupName,
          Tags: list(group(input).tags),
        },
      ],
    }),
    DescribeClusterParameters(input) {
      const { parameters } = group(input);
      const all = Object.entries({ ...DEFAULTS, ...parameters }).map(
        ([ParameterName, ParameterValue]) => ({
          ParameterName,
          ParameterValue,
          Source: ParameterName in parameters ? "user" : "engine-default",
        }),
      );
      // Two pages.
      return input.Marker
        ? { Parameters: all.slice(1) }
        : { Parameters: all.slice(0, 1), Marker: "2" };
    },
    ModifyClusterParameterGroup(input) {
      shift(failures, "ModifyClusterParameterGroup");
      for (const entry of input.Parameters) {
        group(input).parameters[entry.ParameterName] = entry.ParameterValue;
      }
    },
    ResetClusterParameterGroup(input) {
      if (input.ResetAllParameters !== false) group(input).parameters = {};
      for (const { ParameterName } of input.Parameters) {
        delete group(input).parameters[ParameterName];
      }
    },
    DeleteClusterParameterGroup(input) {
      shift(failures, "DeleteClusterParameterGroup");
      group(input);
      groups.delete(input.ParameterGroupName);
    },
    CreateTags: (input) =>
      void Object.assign(tagged(input.ResourceName), pairs(input.Tags)),
    DeleteTags(input) {
      for (const key of input.TagKeys) delete tagged(input.ResourceName)[key];
    },

    CreateClusterSnapshot(input) {
      shift(failures, "CreateClusterSnapshot");
      addSnapshot(input.SnapshotIdentifier, {
        days: input.ManualSnapshotRetentionPeriod,
        tags: pairs(input.Tags),
      });
      shift(lost, "CreateClusterSnapshot");
    },
    CopyClusterSnapshot: (input) =>
      addSnapshot(input.TargetSnapshotIdentifier, {
        days: input.ManualSnapshotRetentionPeriod,
      }),
    DescribeClusterSnapshots(input) {
      const live = snapshot(input);
      return {
        Snapshots: [
          {
            SnapshotIdentifier: input.SnapshotIdentifier,
            SnapshotArn: `arn:aws:redshift:us-west-2:123456789012:snapshot:${live.cluster}/${input.SnapshotIdentifier}`,
            Status: states.shift() ?? live.status,
            SnapshotCreateTime: new Date(live.time),
            ManualSnapshotRetentionPeriod: live.days,
            Tags: list(live.tags),
          },
        ],
      };
    },
    ModifyClusterSnapshot: (input) =>
      void (snapshot(input).days = input.ManualSnapshotRetentionPeriod),
    DeleteClusterSnapshot(input) {
      shift(failures, "DeleteClusterSnapshot");
      snapshot(input);
      snapshots.delete(input.SnapshotIdentifier);
    },

    DescribeLoggingStatus(input) {
      const { logging, tables } = cluster(input);
      return { LoggingEnabled: Boolean(logging), ...logging, S3Tables: tables };
    },
    EnableLogging({ ClusterIdentifier, ...logging }) {
      shift(failures, "EnableLogging");
      cluster({ ClusterIdentifier }).logging = structuredClone(logging);
      shift(lost, "EnableLogging");
    },
    DisableLogging(input) {
      const live = cluster(input);
      if (input.LogDestinationType === "s3table") live.tables = undefined;
      else live.logging = undefined;
    },

    DescribeClusters: (input) => ({
      Clusters: [
        {
          ClusterIdentifier: input.ClusterIdentifier,
          ClusterSnapshotCopyStatus: cluster(input).copy,
        },
      ],
    }),
    EnableSnapshotCopy({ ClusterIdentifier, ...copy }) {
      const live = cluster({ ClusterIdentifier });
      if (live.copy) throw refusal("SnapshotCopyAlreadyEnabledFault");
      live.copy = structuredClone(copy);
      shift(lost, "EnableSnapshotCopy");
    },
    ModifySnapshotCopyRetentionPeriod(input) {
      const { copy } = cluster(input);
      copy[input.Manual ? "ManualSnapshotRetentionPeriod" : "RetentionPeriod"] =
        input.RetentionPeriod;
    },
    DisableSnapshotCopy(input) {
      const live = cluster(input);
      if (!live.copy) throw refusal("SnapshotCopyAlreadyDisabledFault");
      live.copy = undefined;
    },
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const sent = (call: string) =>
  aws.calls.filter(([name]) => name === call).map(([, input]) => input);
const unavailable = () => refusal("InternalFailure", 500);

beforeEach(() => {
  groups = new Map();
  snapshots = new Map();
  clusters = new Map([["warehouse", {}]]);
  failures = {};
  lost = {};
  states = [];
});

describe("RedshiftClusterParameterGroup", () => {
  const deploy = (Parameters?: any[], config: object = {}) =>
    aws.deploy(() => {
      new RedshiftClusterParameterGroup("group", {
        config: {
          ParameterGroupName: "warehouse",
          ParameterGroupFamily: "redshift-2.0",
          Description: "The warehouse",
          Parameters,
          ...config,
        },
      });
    });
  const value = (ParameterName: string, ParameterValue: string) => ({
    ParameterName,
    ParameterValue,
  });
  const live = () => groups.get("warehouse")!;
  const ssl = value("require_ssl", "true");

  it("sets only what differs, and resets the rest", async () => {
    await deploy([ssl], { Tags: { team: "data" } });
    expect(live()).toEqual({
      parameters: { require_ssl: "true" },
      tags: { team: "data" },
    });
    takeWrites();
    await deploy([ssl], { Tags: { team: "data" } });
    expect(takeWrites()).toEqual([]);

    live().parameters = { search_path: "theirs" };
    await deploy([ssl], { Tags: { team: "data" } });
    await deploy([ssl], { Tags: { stage: "dev" } });
    expect(live()).toEqual({
      parameters: { require_ssl: "true" },
      tags: { stage: "dev" },
    });
    expect(sent("ResetClusterParameterGroup")).toEqual([
      {
        ParameterGroupName: "warehouse",
        ResetAllParameters: false,
        Parameters: [{ ParameterName: "search_path" }],
      },
    ]);
    expect(sent("CreateTags")[0].ResourceName).toBe(
      "arn:aws:redshift:us-west-2:123456789012:parametergroup:warehouse",
    );

    await deploy();
    expect(live()).toEqual({ parameters: {}, tags: {} });
    await aws.destroy();
    expect(groups.size).toBe(0);
  });

  it("accepts the WLM configuration in another form", async () => {
    const wlm = value("wlm_json_configuration", '[{"a": 1, "b": 2}]');
    await deploy([wlm]);
    live().parameters.wlm_json_configuration = '[{"b":2,"a":1}]';
    takeWrites();
    await deploy([wlm]);
    expect(takeWrites()).toEqual([]);
    live().parameters.wlm_json_configuration = '[{"b":3,"a":1}]';
    await deploy([wlm]);
    expect(takeWrites()).toEqual(["ModifyClusterParameterGroup"]);
    await deploy([{ ...wlm, ApplyType: "dynamic" }]);
    expect(sent("ModifyClusterParameterGroup")[0].Parameters).toEqual([
      { ...wlm, ApplyType: "dynamic" },
    ]);
  });

  it("sends at most 20 parameters in a request", async () => {
    await deploy(
      Array.from({ length: 21 }, (_, index) => value(`p${index}`, "1")),
    );
    expect(
      sent("ModifyClusterParameterGroup").map(
        (input) => input.Parameters.length,
      ),
    ).toEqual([20, 1]);
  });

  it("waits while Redshift works on the group", async () => {
    failures.ModifyClusterParameterGroup = [
      fault("InvalidClusterParameterGroupState"),
    ];
    await deploy([ssl]);
    expect(live().parameters).toEqual({ require_ssl: "true" });
    expect(sent("CreateClusterParameterGroup")).toHaveLength(1);
  });

  it("deletes a new group whose parameters are refused", async () => {
    failures.ModifyClusterParameterGroup = [refusal("InvalidParameterValue")];
    await expect(deploy([ssl])).rejects.toThrow("InvalidParameterValue");
    expect(groups.size).toBe(0);
    await deploy([ssl]);
    expect(live().parameters).toEqual({ require_ssl: "true" });
  });

  it("keeps a group that it didn't make", async () => {
    groups.set("warehouse", { parameters: {}, tags: {} });
    await expect(deploy()).rejects.toThrow("already exists");
    await aws.destroy();
    expect(groups.size).toBe(1);

    groups.clear();
    lost.CreateClusterParameterGroup = [unavailable()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await aws.destroy().catch(() => {});
    expect(groups.size).toBe(1);
  });

  it("says why a group can't be deleted or replaced", async () => {
    await deploy();
    await expect(deploy([], { Description: "Other" })).rejects.toThrow(
      "can't change Description",
    );
    failures.DeleteClusterParameterGroup = [
      fault("InvalidClusterParameterGroupState"),
    ];
    await expect(aws.destroy()).rejects.toThrow("no cluster uses");
  });
});

describe("RedshiftClusterSnapshot", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new RedshiftClusterSnapshot("backup", {
        config: {
          SnapshotIdentifier: "before-migration",
          ClusterIdentifier: "warehouse",
          ...config,
        },
      });
    });
  const copy = {
    ClusterIdentifier: undefined,
    SourceSnapshotIdentifier: "rs:warehouse-2027-01-01",
  };
  const live = () => snapshots.get("before-migration")!;

  it("waits for the snapshot, and changes it in place", async () => {
    await deploy({ Tags: { team: "data" } });
    expect(live()).toMatchObject({ days: -1, tags: { team: "data" } });
    expect(states).toEqual([]);
    takeWrites();
    await deploy({ Tags: { team: "data" } });
    expect(takeWrites()).toEqual([]);

    await deploy({ ManualSnapshotRetentionPeriod: 30, AllowDeletion: true });
    expect(live()).toMatchObject({ days: 30, tags: {} });
    expect(sent("ModifyClusterSnapshot")[0]).not.toHaveProperty("Force");
  });

  it("copies an automated snapshot, and tags the copy when it's ready", async () => {
    await deploy({ ...copy, Tags: { team: "data" } });
    expect(takeWrites()).toEqual(["CopyClusterSnapshot", "CreateTags"]);
    expect(live().tags).toEqual({ team: "data" });
  });

  it("needs one source", async () => {
    await expect(deploy({ ClusterIdentifier: undefined })).rejects.toThrow(
      "Set either ClusterIdentifier",
    );
    await expect(
      deploy({ SourceSnapshotIdentifier: "rs:warehouse" }),
    ).rejects.toThrow("Set either ClusterIdentifier");
  });

  it("deletes the backup only if the config allows it", async () => {
    await deploy();
    await expect(aws.deploy(() => {})).rejects.toThrow("It is a backup");
    await expect(aws.destroy()).rejects.toThrow("Refusing to delete");
    await expect(deploy({ ManualSnapshotRetentionPeriod: 1 })).rejects.toThrow(
      "would delete this backup sooner",
    );
    expect(live().days).toBe(-1);

    await deploy({ AllowDeletion: true });
    await aws.destroy();
    expect(snapshots.size).toBe(0);
  });

  it("keeps a longer period that someone set", async () => {
    await deploy({ ManualSnapshotRetentionPeriod: 30 });
    for (const days of [-1, 90]) {
      live().days = days;
      takeWrites();
      await expect(
        deploy({ ManualSnapshotRetentionPeriod: 30 }),
      ).rejects.toThrow(`30 instead of ${days}, Redshift would delete`);
      // Longer than in the last deploy, but still shorter than the live one.
      await expect(
        deploy({ ManualSnapshotRetentionPeriod: 60, Tags: { team: "data" } }),
      ).rejects.toThrow(`60 instead of ${days}, Redshift would delete`);
      expect(takeWrites()).toEqual([]);
      expect(live().days).toBe(days);
    }

    await deploy({ ManualSnapshotRetentionPeriod: 90 });
    live().days = 7;
    await deploy({ ManualSnapshotRetentionPeriod: 90 });
    expect(live().days).toBe(90);

    live().days = -1;
    await deploy({ ManualSnapshotRetentionPeriod: 30, AllowDeletion: true });
    expect(live().days).toBe(30);
  });

  it("keeps another snapshot that has the name now", async () => {
    await deploy({ AllowDeletion: true });
    live().time = "2027-01-02T00:00:00.000Z";
    await expect(aws.destroy()).rejects.toThrow("Someone deleted that one");
    expect(snapshots.size).toBe(1);
  });

  it("says why Redshift refuses to delete it", async () => {
    await deploy({ AllowDeletion: true });
    failures.DeleteClusterSnapshot = [fault("InvalidClusterSnapshotState")];
    await expect(aws.destroy()).rejects.toThrow("remove their access first");
  });

  it("doesn't take over a snapshot", async () => {
    addSnapshot("before-migration", {});
    await expect(deploy({ AllowDeletion: true })).rejects.toThrow(
      "Refusing to take over",
    );
    await aws.destroy();
    expect(snapshots.size).toBe(1);

    snapshots.clear();
    lost.CreateClusterSnapshot = [unavailable()];
    await expect(deploy({ AllowDeletion: true })).rejects.toThrow();
    await expect(deploy({ AllowDeletion: true })).rejects.toThrow();
    await aws.destroy().catch(() => {});
    expect(snapshots.size).toBe(1);
  });

  it("waits while the cluster is busy", async () => {
    failures.CreateClusterSnapshot = [fault("InvalidClusterState")];
    const config = {
      SnapshotIdentifier: "before-migration",
      ClusterIdentifier: "warehouse",
    };
    const snapshot: any = new RedshiftClusterSnapshot("backup", { config });
    const error = await snapshot.create(config).catch((error: any) => error);
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error.callbackContext).toBeUndefined();
  });
});

describe("RedshiftLogging", () => {
  const deploy = (config: any) =>
    aws.deploy(() => {
      new RedshiftLogging("audit", {
        config: { ClusterIdentifier: "warehouse", ...config },
      });
    });
  const s3 = { LogDestinationType: "s3", BucketName: "logs" };
  const cloudwatch = {
    LogDestinationType: "cloudwatch",
    LogExports: ["userlog", "connectionlog"],
  };
  const live = () => clusters.get("warehouse")!;

  it("changes the destination, and turns only audit logging off", async () => {
    live().tables = { S3Tables: ["stl_query"] };
    await deploy({ ...s3, S3KeyPrefix: "audit/" });
    live().logging.LogExports = ["connectionlog", "userlog", "useractivitylog"];
    takeWrites();
    await deploy({ ...s3, S3KeyPrefix: "audit/" });
    expect(takeWrites()).toEqual([]);

    await deploy(cloudwatch);
    live().logging.LogExports.reverse();
    takeWrites();
    await deploy(cloudwatch);
    expect(takeWrites()).toEqual([]);
    live().logging.LogExports = ["userlog"];
    await deploy(cloudwatch);
    expect(live().logging.LogExports).toEqual(cloudwatch.LogExports);

    await aws.destroy();
    expect(live()).toEqual({
      logging: undefined,
      tables: { S3Tables: ["stl_query"] },
    });
  });

  it("refuses logging that is on already", async () => {
    live().logging = { BucketName: "theirs" };
    await expect(deploy(s3)).rejects.toThrow("already has audit logging");
    await aws.destroy();
    expect(live().logging).toEqual({ BucketName: "theirs" });
  });

  it("doesn't take system tables for audit logs", async () => {
    live().logging = { LogDestinationType: "s3table" };
    await deploy(s3);
    expect(live().logging).toMatchObject({ BucketName: "logs" });
  });

  it("sends the call again after a lost answer", async () => {
    lost.EnableLogging = [unavailable()];
    await deploy(s3);
    expect(takeWrites()).toEqual(["EnableLogging", "EnableLogging"]);
    await aws.destroy();
    expect(live().logging).toBeUndefined();
  });

  it("turns logging on again, and accepts that the cluster is gone", async () => {
    await deploy(s3);
    live().logging = undefined;
    await deploy(s3);
    expect(live().logging).toBeDefined();
    clusters.clear();
    await aws.destroy();
  });

  it("refuses to remove a setting that Redshift could keep", async () => {
    await deploy({ ...s3, S3KeyPrefix: "audit/", LogExports: ["userlog"] });
    await expect(deploy({ ...s3, LogExports: ["userlog"] })).rejects.toThrow(
      "how to remove S3KeyPrefix",
    );
    await expect(deploy({ ...s3, S3KeyPrefix: "audit/" })).rejects.toThrow(
      "how to remove LogExports",
    );
    await deploy(cloudwatch);
    expect(live().logging.LogDestinationType).toBe("cloudwatch");
  });

  it("keeps the prefix and the logs that someone else chose", async () => {
    await deploy(s3);
    Object.assign(live().logging, {
      S3KeyPrefix: "theirs/",
      LogExports: ["userlog"],
    });
    await deploy({ ...s3, BucketName: "other" });
    expect(live().logging).toEqual({
      ...s3,
      BucketName: "other",
      S3KeyPrefix: "theirs/",
      LogExports: ["userlog"],
    });
    // CloudWatch takes no prefix.
    await deploy(cloudwatch);
    expect(live().logging).toEqual(cloudwatch);
  });

  it("refuses settings that don't fit the destination", async () => {
    for (const [config, message] of [
      [{ LogDestinationType: "s3" }, "needs a BucketName"],
      [{ ...cloudwatch, BucketName: "logs" }, "only works with"],
      [{ LogDestinationType: "cloudwatch" }, "needs LogExports"],
    ] as const) {
      await expect(deploy(config)).rejects.toThrow(message);
    }
    expect(takeWrites()).toEqual([]);
  });
});

describe("RedshiftSnapshotCopyConfiguration", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new RedshiftSnapshotCopyConfiguration("copies", {
        config: {
          ClusterIdentifier: "warehouse",
          DestinationRegion: "eu-central-1",
          RetentionPeriod: 7,
          ...config,
        },
      });
    });
  const live = () => clusters.get("warehouse")!;

  it("changes both periods in place", async () => {
    await deploy();
    await deploy({ RetentionPeriod: 14, ManualSnapshotRetentionPeriod: 90 });
    expect(live().copy).toMatchObject({
      RetentionPeriod: 14,
      ManualSnapshotRetentionPeriod: 90,
    });
    expect(takeWrites()).toEqual([
      "EnableSnapshotCopy",
      "ModifySnapshotCopyRetentionPeriod",
      "ModifySnapshotCopyRetentionPeriod",
    ]);
    await deploy({ RetentionPeriod: 14, ManualSnapshotRetentionPeriod: 90 });
    expect(takeWrites()).toEqual([]);
    await expect(deploy({ RetentionPeriod: 14 })).rejects.toThrow(
      "how to remove ManualSnapshotRetentionPeriod",
    );
    await aws.destroy();
    expect(live().copy).toBeUndefined();
  });

  it("deletes older copies only if the config allows it", async () => {
    await deploy();
    await expect(deploy({ RetentionPeriod: 3 })).rejects.toThrow(
      "deletes every automated copy that is older",
    );
    // Someone else made the live period longer.
    live().copy.RetentionPeriod = 35;
    await expect(deploy()).rejects.toThrow(
      "deletes every automated copy that is older",
    );
    expect(live().copy.RetentionPeriod).toBe(35);
    await deploy({ RetentionPeriod: 3, DeleteOlderCopies: true });
    expect(live().copy.RetentionPeriod).toBe(3);
  });

  it("keeps a copy to another Region than its own", async () => {
    await deploy();
    await expect(deploy({ DestinationRegion: "us-east-1" })).rejects.toThrow(
      "can't change DestinationRegion",
    );
    live().copy.DestinationRegion = "us-east-1";
    await expect(deploy({ RetentionPeriod: 14 })).rejects.toThrow(
      "Someone changed that outside Notation",
    );
    await expect(aws.destroy()).rejects.toThrow(
      "Someone changed that outside Notation",
    );
    expect(live().copy).toMatchObject({ RetentionPeriod: 7 });
  });

  it("refuses a copy that exists, and finishes after a lost answer", async () => {
    live().copy = { DestinationRegion: "us-east-1", RetentionPeriod: 7 };
    await expect(deploy()).rejects.toThrow("already copies the snapshots");
    await aws.destroy();
    expect(live().copy).toBeDefined();

    live().copy = undefined;
    lost.EnableSnapshotCopy = [unavailable()];
    await deploy();
    await aws.destroy();
    expect(live().copy).toBeUndefined();
  });
});
