import { afterEach, beforeEach, expect, it } from "vitest";
import { RDSDBClusterSnapshot, RDSDBSnapshot } from "src/resources/rds";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = {
  Status: string;
  SnapshotCreateTime: Date;
  TagList: { Key: string; Value: string }[];
  DBSnapshotArn: string;
  DBClusterSnapshotArn: string;
};

let snapshots: Map<string, Live>;
/** The accounts that each snapshot is shared with. */
let shares: Map<string, string[]>;
/** The states that the next reads return. */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const require = (name: string, code: string) => {
  const live = snapshots.get(name);
  if (!live) throw awsError(code, `${name} not found`, 404);
  return live;
};
const live = (
  name: string,
  Tags: Live["TagList"] = [],
  time = "2026-01-02T03:04:05.000Z",
): Live => ({
  Status: "available",
  SnapshotCreateTime: new Date(time),
  TagList: Tags,
  DBSnapshotArn: `arn:aws:rds:::snapshot:${name}`,
  DBClusterSnapshotArn: `arn:aws:rds:::cluster-snapshot:${name}`,
});

/** The calls of one kind, whose names and members differ only by `infix`. */
function answers(infix: "" | "Cluster") {
  const id = `DB${infix}SnapshotIdentifier`;
  const missing = `DB${infix}SnapshotNotFoundFault`;
  const make = (call: string) => (input: any) => {
    failing(call);
    const name = input[id] ?? input[`TargetDB${infix}SnapshotIdentifier`];
    if (snapshots.has(name)) {
      throw awsError(`DB${infix}SnapshotAlreadyExistsFault`);
    }
    snapshots.set(name, live(name, input.Tags));
    shares.set(name, []);
    states = ["creating", "creating"];
  };
  return {
    [`CreateDB${infix}Snapshot`]: make(`CreateDB${infix}Snapshot`),
    [`CopyDB${infix}Snapshot`]: make(`CopyDB${infix}Snapshot`),
    [`DescribeDB${infix}Snapshots`]: (input: any) => {
      failing(`DescribeDB${infix}Snapshots`);
      const entry = require(input[id], missing);
      const Status = states.shift() ?? entry.Status;
      if (Status === "gone") {
        snapshots.delete(input[id]);
        throw awsError(missing, "", 404);
      }
      return {
        [`DB${infix}Snapshots`]: [{ ...entry, [id]: input[id], Status }],
      };
    },
    [`DescribeDB${infix}SnapshotAttributes`]: (input: any) => ({
      [`DB${infix}SnapshotAttributesResult`]: {
        [`DB${infix}SnapshotAttributes`]: [
          {
            AttributeName: "restore",
            AttributeValues: shares.get(input[id]),
          },
        ],
      },
    }),
    [`ModifyDB${infix}SnapshotAttribute`]: (input: any) => {
      failing(`ModifyDB${infix}SnapshotAttribute`);
      const { ValuesToAdd = [], ValuesToRemove = [] } = input;
      shares.set(input[id], [
        ...shares
          .get(input[id])!
          .filter((account) => !ValuesToRemove.includes(account)),
        ...ValuesToAdd,
      ]);
    },
    [`DeleteDB${infix}Snapshot`]: (input: any) => {
      failing(`DeleteDB${infix}Snapshot`);
      require(input[id], missing);
      states = ["available", "deleting", "gone"];
    },
  };
}

const byArn = (arn: string) => snapshots.get(arn.split(":").at(-1)!)!;

beforeEach(() => {
  snapshots = new Map();
  shares = new Map();
  states = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("rds", "RDSClient"),
    [RDSDBSnapshot, RDSDBClusterSnapshot],
    {
      ...answers(""),
      ...answers("Cluster"),
      ListTagsForResource: ({ ResourceName }) => ({
        TagList: byArn(ResourceName).TagList,
      }),
      AddTagsToResource({ ResourceName, Tags }) {
        byArn(ResourceName).TagList.push(...Tags);
      },
      RemoveTagsFromResource({ ResourceName, TagKeys }) {
        const entry = byArn(ResourceName);
        entry.TagList = entry.TagList.filter(
          ({ Key }) => !TagKeys.includes(Key),
        );
      },
    },
  );
});

afterEach(() => fake.restore());

const ACCOUNT = "111111111111";
const OTHER = "222222222222";

type Settings = {
  SharedAccounts?: string[];
  AllowDeletion?: boolean;
  Tags?: Record<string, string>;
};
const kinds = {
  "DB instance": {
    infix: "",
    take: (config: object) =>
      new RDSDBSnapshot("backup", {
        config: {
          DBSnapshotIdentifier: "shop-v1",
          DBInstanceIdentifier: "shop",
          ...config,
        },
      }),
    copy: (config: object) =>
      new RDSDBSnapshot("backup", {
        config: {
          DBSnapshotIdentifier: "shop-v1",
          SourceDBSnapshotIdentifier: "source",
          ...config,
        },
      }),
  },
  "DB cluster": {
    infix: "Cluster",
    take: (config: object) =>
      new RDSDBClusterSnapshot("backup", {
        config: {
          DBClusterSnapshotIdentifier: "shop-v1",
          DBClusterIdentifier: "shop",
          ...config,
        },
      }),
    copy: (config: object) =>
      new RDSDBClusterSnapshot("backup", {
        config: {
          DBClusterSnapshotIdentifier: "shop-v1",
          SourceDBClusterSnapshotIdentifier: "source",
          ...config,
        },
      }),
  },
};

const calls = () => fake.takeWrites().map(([call]) => call);

it.each(Object.entries(kinds))(
  "takes, changes and deletes a snapshot of a %s",
  async (_, { infix, take }) => {
    const deploy = (config: Settings = {}) => fake.deploy(() => take(config));
    await deploy({ Tags: { team: "shop" } });
    expect(fake.takeWrites()).toEqual([
      [
        `CreateDB${infix}Snapshot`,
        {
          [`DB${infix}SnapshotIdentifier`]: "shop-v1",
          [infix ? "DBClusterIdentifier" : "DBInstanceIdentifier"]: "shop",
          Tags: [{ Key: "team", Value: "shop" }],
        },
      ],
    ]);
    await deploy({ Tags: { team: "shop" } });
    expect(calls()).toEqual([]);

    await deploy({ SharedAccounts: [ACCOUNT, OTHER] });
    await deploy({ SharedAccounts: [OTHER, ACCOUNT] });
    await deploy({ SharedAccounts: [OTHER] });
    expect(shares.get("shop-v1")).toEqual([OTHER]);
    const share = `ModifyDB${infix}SnapshotAttribute`;
    expect(calls()).toEqual([share, "RemoveTagsFromResource", share]);

    await expect(fake.destroy()).rejects.toThrow("Set AllowDeletion to true");
    await expect(fake.deploy(() => {})).rejects.toThrow("It is a backup");
    expect(calls()).toEqual([]);
    await deploy({ SharedAccounts: [OTHER], AllowDeletion: true });
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(snapshots.size).toBe(0);
    expect(calls()).toEqual([`DeleteDB${infix}Snapshot`]);
  },
);

it.each(Object.entries(kinds))(
  "copies a snapshot of a %s and shares it when it is ready",
  async (_, { infix, copy }) => {
    await fake.deploy(() =>
      copy({ KmsKeyId: "alias/backup", SharedAccounts: [ACCOUNT] }),
    );
    expect(fake.takeWrites()).toEqual([
      [
        `CopyDB${infix}Snapshot`,
        expect.objectContaining({
          [`SourceDB${infix}SnapshotIdentifier`]: "source",
          [`TargetDB${infix}SnapshotIdentifier`]: "shop-v1",
          KmsKeyId: "alias/backup",
        }),
      ],
      [
        `ModifyDB${infix}SnapshotAttribute`,
        {
          [`DB${infix}SnapshotIdentifier`]: "shop-v1",
          AttributeName: "restore",
          ValuesToAdd: [ACCOUNT],
        },
      ],
    ]);
  },
);

const take = (config: Settings & Record<string, unknown> = {}) =>
  fake.deploy(() => kinds["DB instance"].take(config));

it("keeps waiting for a slow snapshot before it shares it", async () => {
  const deployed = take({ SharedAccounts: [ACCOUNT] });
  while (snapshots.size === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  // More often than `finishCreate` waits by itself.
  states = Array.from({ length: 10 }, () => "creating");
  await deployed;
  expect(shares.get("shop-v1")).toEqual([ACCOUNT]);
  expect(calls()).toEqual(["CreateDBSnapshot", "ModifyDBSnapshotAttribute"]);
}, 30_000);

it("records a snapshot that RDS refuses to share, and shares it later", async () => {
  failures.ModifyDBSnapshotAttribute = [
    awsError("InvalidDBSnapshotStateFault", "The key is the default key"),
  ];
  await expect(take({ SharedAccounts: [ACCOUNT] })).rejects.toThrow(
    "The key is the default key",
  );
  await take({ SharedAccounts: [ACCOUNT] });
  expect(shares.get("shop-v1")).toEqual([ACCOUNT]);
  expect(calls()).toEqual([
    "CreateDBSnapshot",
    "ModifyDBSnapshotAttribute",
    "ModifyDBSnapshotAttribute",
  ]);
});

it("makes a snapshot private that someone made public", async () => {
  await take();
  shares.set("shop-v1", ["all", OTHER]);
  await take();
  expect(shares.get("shop-v1")).toEqual([]);
});

it("waits until the database can be backed up", async () => {
  const busy = () => awsError("InvalidDBInstanceStateFault", "backing-up");
  failures.CreateDBSnapshot = [busy(), busy()];
  await take();
  expect(snapshots.size).toBe(1);
});

it("doesn't take over or delete the snapshot of someone else", async () => {
  snapshots.set("shop-v1", live("shop-v1"));
  shares.set("shop-v1", []);
  await expect(take({ AllowDeletion: true })).rejects.toThrow(
    "Refusing to take over",
  );
  await fake.destroy().catch(() => {});
  expect(snapshots.size).toBe(1);
  expect(calls()).toEqual([]);
});

it("doesn't take over a snapshot after a lost answer", async () => {
  failures.CreateDBSnapshot = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await expect(take({ AllowDeletion: true })).rejects.toThrow();
  snapshots.set("shop-v1", live("shop-v1"));
  shares.set("shop-v1", []);
  await expect(take({ AllowDeletion: true })).rejects.toThrow();
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(snapshots.size).toBe(1);
});

it("doesn't change or delete another snapshot with the name", async () => {
  await take({ AllowDeletion: true });
  snapshots.set("shop-v1", live("shop-v1", [], "2026-05-05T00:00:00.000Z"));
  await expect(fake.destroy()).rejects.toThrow("Someone deleted that one");
  expect(snapshots.size).toBe(1);
  expect(calls()).toEqual(["CreateDBSnapshot"]);
});

it.each(Object.entries(kinds))(
  "doesn't adopt another snapshot of a %s when it allows the deletion",
  async (_, { infix, take }) => {
    const deploy = (config: Settings = {}) => fake.deploy(() => take(config));
    await deploy();
    snapshots.set("shop-v1", live("shop-v1", [], "2026-05-05T00:00:00.000Z"));
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(deploy({ AllowDeletion: true })).rejects.toThrow(
        "Someone deleted that one",
      );
    }
    await expect(fake.destroy()).rejects.toThrow();
    await expect(fake.deploy(() => {})).rejects.toThrow();
    expect(snapshots.size).toBe(1);
    expect(calls()).toEqual([`CreateDB${infix}Snapshot`]);
  },
);

it("reports a failed snapshot, and a refused delete", async () => {
  await take({ AllowDeletion: true });
  failures.DeleteDBSnapshot = [
    awsError("InvalidDBSnapshotStateFault", "in use by AWS Backup"),
  ];
  await expect(fake.destroy()).rejects.toThrow("in use by AWS Backup");
  snapshots.get("shop-v1")!.Status = "failed";
  await expect(take({ AllowDeletion: true })).rejects.toThrow("failed");
  await fake.destroy();
  expect(snapshots.size).toBe(0);
});

it("refuses a change of what the snapshot has", async () => {
  await take({ AllowDeletion: true });
  await expect(
    take({ AllowDeletion: true, DBInstanceIdentifier: "other" }),
  ).rejects.toThrow("the data of one moment");
  expect(calls()).toEqual(["CreateDBSnapshot"]);
});

it.each([
  [{ SourceDBSnapshotIdentifier: "source" }, "Set either"],
  [{ DBInstanceIdentifier: undefined }, "Set either"],
  [{ KmsKeyId: "alias/backup" }, "KmsKeyId only work with"],
  [{ DBSnapshotIdentifier: "Shop" }, "lowercase"],
  [{ SharedAccounts: ["all"] }, "12 digits"],
])("refuses the config %j", async (config, message) => {
  await expect(take(config)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});
