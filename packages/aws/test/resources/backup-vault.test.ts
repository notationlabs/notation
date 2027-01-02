import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BackupVault,
  BackupVaultAccessPolicy,
  BackupVaultLockConfiguration,
  BackupVaultNotifications,
} from "src/resources/backup";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { BackupClient } = createRequire(
  require.resolve("@notation/blueprints-aws-backup"),
)("@aws-sdk/client-backup");

const DAY = 86_400_000;
const arnOf = (name: string) =>
  `arn:aws:backup:us-west-2:123456789012:backup-vault:${name}`;
const TopicArn = "arn:aws:sns:us-west-2:123456789012:backups";

type Vault = {
  tags: Record<string, string>;
  state?: string;
  points?: number;
  policy?: string;
  notifications?: any;
  lock?: {
    MinRetentionDays?: number;
    MaxRetentionDays?: number;
    LockDate?: Date;
  };
};
let vaults: Map<string, Vault>;
let mayList: boolean;
/** Runs after the fake made a change, such as to lose its answer. */
let afterWrite: (call: string) => void;

// AWS Backup answers so for a vault that doesn't exist.
const denied = () =>
  refusal(
    "AccessDeniedException",
    403,
    "Insufficient privileges to perform this action.",
  );
const vault = (name: string) => {
  const found = vaults.get(name);
  if (!found) throw denied();
  return found;
};
const byArn = (arn: string) => vault(arn.split(":").at(-1)!);
const missing = () => refusal("ResourceNotFoundException");
const create =
  (call: string) =>
  ({ BackupVaultName, BackupVaultTags }: any) => {
    if (vaults.has(BackupVaultName)) throw refusal("AlreadyExistsException");
    vaults.set(BackupVaultName, { tags: BackupVaultTags ?? {} });
    afterWrite(call);
  };

const aws = useFakeAws({
  client: BackupClient,
  classes: [
    BackupVault,
    BackupVaultAccessPolicy,
    BackupVaultLockConfiguration,
    BackupVaultNotifications,
  ],
  answers: {
    // Two pages, to check that each one is read.
    ListBackupVaults({ NextToken }) {
      if (!mayList) throw denied();
      return NextToken
        ? {
            BackupVaultList: [...vaults.keys()].map((BackupVaultName) => ({
              BackupVaultName,
            })),
          }
        : { BackupVaultList: [], NextToken: "2" };
    },
    DescribeBackupVault({ BackupVaultName }) {
      const { lock, state, points = 0 } = vault(BackupVaultName);
      return {
        BackupVaultName,
        BackupVaultArn: arnOf(BackupVaultName),
        VaultState: state,
        NumberOfRecoveryPoints: points,
        Locked: Boolean(lock),
        ...lock,
      };
    },
    CreateBackupVault: create("CreateBackupVault"),
    CreateLogicallyAirGappedBackupVault: create("CreateLogicallyAirGapped"),
    CreateLocalBackupVault: create("CreateLocalBackupVault"),
    DeleteBackupVault({ BackupVaultName }) {
      vault(BackupVaultName);
      vaults.delete(BackupVaultName);
    },
    ListTags: ({ ResourceArn }) => ({ Tags: byArn(ResourceArn).tags }),
    TagResource: ({ ResourceArn, Tags }) =>
      void Object.assign(byArn(ResourceArn).tags, Tags),
    UntagResource({ ResourceArn, TagKeyList }) {
      for (const key of TagKeyList) delete byArn(ResourceArn).tags[key];
    },
    GetBackupVaultAccessPolicy({ BackupVaultName }) {
      const { policy } = vault(BackupVaultName);
      if (!policy) throw missing();
      return { BackupVaultName, Policy: policy };
    },
    PutBackupVaultAccessPolicy({ BackupVaultName, Policy }) {
      vault(BackupVaultName).policy = Policy;
      afterWrite("PutBackupVaultAccessPolicy");
    },
    DeleteBackupVaultAccessPolicy: ({ BackupVaultName }) =>
      void (vault(BackupVaultName).policy = undefined),
    GetBackupVaultNotifications({ BackupVaultName }) {
      const { notifications } = vault(BackupVaultName);
      if (!notifications) throw missing();
      return { BackupVaultName, ...notifications };
    },
    PutBackupVaultNotifications({ BackupVaultName, ...settings }) {
      vault(BackupVaultName).notifications = settings;
    },
    DeleteBackupVaultNotifications: ({ BackupVaultName }) =>
      void (vault(BackupVaultName).notifications = undefined),
    PutBackupVaultLockConfiguration({
      BackupVaultName,
      ChangeableForDays: days,
      ...limits
    }) {
      vault(BackupVaultName).lock = {
        ...limits,
        ...(days && { LockDate: new Date(Date.now() + days * DAY) }),
      };
    },
    DeleteBackupVaultLockConfiguration: ({ BackupVaultName }) =>
      void (vault(BackupVaultName).lock = undefined),
  },
});

const lastInput = (name: string) =>
  aws.calls.filter(([call]) => call === name).at(-1)?.[1];
/** Returns the calls that changed something since the last time. */
const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};

beforeEach(() => {
  vaults = new Map();
  mayList = true;
  afterWrite = () => {};
});

describe("BackupVault", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new BackupVault("vault", {
        config: { BackupVaultName: "shop", ...config } as never,
      });
    });

  it("creates a vault, repairs its tags and deletes it", async () => {
    await deploy({ Tags: { team: "shop" } });
    expect(takeWrites()).toEqual(["CreateBackupVault"]);
    await deploy({ Tags: { team: "shop" } });
    expect(takeWrites()).toEqual([]);

    vaults.get("shop")!.tags = { team: "other", extra: "1" };
    await deploy({ Tags: { team: "shop" } });
    expect(vaults.get("shop")!.tags).toEqual({ team: "shop" });

    await aws.destroy();
    expect(vaults.size).toBe(0);
  });

  it("waits until the vault is there", async () => {
    let reads = 0;
    afterWrite = () => {
      const created = vaults.get("shop")!;
      Object.defineProperty(created, "state", {
        get: () => (++reads < 3 ? "CREATING" : "AVAILABLE"),
      });
    };
    await deploy();
    expect(reads).toBeGreaterThanOrEqual(3);
  });

  it("refuses a vault that exists, and keeps it", async () => {
    vaults.set("shop", { tags: {} });
    await expect(deploy()).rejects.toThrow("already has a vault named shop");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
    expect(vaults.has("shop")).toBe(true);
  });

  it("refuses a vault that someone creates after the read", async () => {
    const reads = vi.spyOn(vaults, "get").mockReturnValueOnce(undefined);
    const has = vi.spyOn(vaults, "keys").mockReturnValueOnce([].values());
    vaults.set("shop", { tags: {} });
    await expect(deploy()).rejects.toThrow("already has a vault named shop");
    expect(reads).toHaveBeenCalled();
    expect(has).toHaveBeenCalled();
    await aws.destroy();
    expect(vaults.has("shop")).toBe(true);
  });

  it("doesn't take over the vault of an interrupted create", async () => {
    afterWrite = () => {
      throw refusal("ServiceUnavailableException", 500);
    };
    await expect(deploy()).rejects.toThrow();
    afterWrite = () => {};
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual(["CreateBackupVault"]);
  });

  it("never deletes recovery points", async () => {
    await deploy();
    vaults.get("shop")!.points = 2;
    await expect(aws.destroy()).rejects.toThrow("has recovery points (2)");
    expect(vaults.has("shop")).toBe(true);
    expect(aws.writes()).not.toContain("DeleteBackupVault");
  });

  it("counts a vault as gone only if the list of vaults works", async () => {
    await deploy();
    vaults.clear();
    mayList = false;
    await expect(aws.destroy()).rejects.toThrow("Insufficient privileges");
    mayList = true;
    await aws.destroy();
    expect(aws.writes()).not.toContain("DeleteBackupVault");
  });

  it("refuses to replace a vault", async () => {
    await deploy();
    takeWrites();
    await expect(deploy({ EncryptionKeyArn: "arn:key" })).rejects.toThrow(
      "AWS Backup sets EncryptionKeyArn only when it creates a vault",
    );
    await expect(deploy({ BackupVaultName: "other" })).rejects.toThrow(
      "AWS Backup sets BackupVaultName only when it creates a vault",
    );
    expect(takeWrites()).toEqual([]);
  });

  it("creates an air-gapped vault only when config accepts its lock", async () => {
    const config = {
      VaultType: "LOGICALLY_AIR_GAPPED_BACKUP_VAULT",
      MinRetentionDays: 7,
      MaxRetentionDays: 35,
    };
    await expect(deploy(config)).rejects.toThrow(
      "set AcceptPermanentLock to true",
    );
    expect(aws.writes()).toEqual([]);
    await deploy({ ...config, AcceptPermanentLock: true });
    expect(aws.writes()).toEqual(["CreateLogicallyAirGappedBackupVault"]);
    expect(lastInput("CreateLogicallyAirGappedBackupVault")).toMatchObject({
      BackupVaultName: "shop",
      MinRetentionDays: 7,
      MaxRetentionDays: 35,
    });
  });

  it("creates a local vault", async () => {
    const config = { ApplianceArn: "arn:box", EncryptionKeyArn: "arn:key" };
    await deploy({ VaultType: "LOCAL_BACKUP_VAULT", ...config });
    expect(lastInput("CreateLocalBackupVault")).toMatchObject(config);
  });

  it.each([
    [{ MinRetentionDays: 7 }, "MinRetentionDays is only for"],
    [{ ApplianceArn: "arn:box" }, "ApplianceArn is only for"],
    [{ VaultType: "LOCAL_BACKUP_VAULT" }, "needs ApplianceArn"],
    [
      { VaultType: "LOCAL_BACKUP_VAULT", ApplianceArn: "arn:box" },
      "needs EncryptionKeyArn",
    ],
    [
      { VaultType: "LOGICALLY_AIR_GAPPED_BACKUP_VAULT" },
      "needs MinRetentionDays",
    ],
  ])("refuses %o", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(aws.writes()).toEqual([]);
  });
});

describe("BackupVaultLockConfiguration", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new BackupVaultLockConfiguration("lock", {
        config: { BackupVaultName: "shop", ...config } as never,
      });
    });
  const lock = () => vaults.get("shop")!.lock;

  beforeEach(() => {
    vaults.set("shop", { tags: {} });
  });

  it("sets, repairs and removes a governance lock", async () => {
    await deploy({ MinRetentionDays: 7 });
    expect(lastInput("PutBackupVaultLockConfiguration")).toEqual({
      BackupVaultName: "shop",
      MinRetentionDays: 7,
    });
    takeWrites();
    await deploy({ MinRetentionDays: 7 });
    expect(takeWrites()).toEqual([]);

    // A limit that someone else added is drift too.
    vaults.get("shop")!.lock = { MinRetentionDays: 7, MaxRetentionDays: 30 };
    await deploy({ MinRetentionDays: 7 });
    expect(lock()?.MaxRetentionDays).toBeUndefined();

    await aws.destroy();
    expect(lock()).toBeUndefined();
  });

  it("refuses a lock that exists, and keeps it", async () => {
    vaults.get("shop")!.lock = { MinRetentionDays: 90 };
    await expect(deploy({ MinRetentionDays: 7 })).rejects.toThrow(
      "already has a lock",
    );
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
  });

  it("makes a compliance lock only when config accepts it", async () => {
    await expect(deploy({ ChangeableForDays: 3 })).rejects.toThrow(
      "set AcceptPermanentLock to true",
    );
    expect(aws.writes()).toEqual([]);
    await deploy({ ChangeableForDays: 3, AcceptPermanentLock: true });
    expect(lock()?.LockDate).toBeInstanceOf(Date);
    takeWrites();
    await deploy({ ChangeableForDays: 3, AcceptPermanentLock: true });
    expect(takeWrites()).toEqual([]);
  });

  it("never changes or removes a permanent lock", async () => {
    const config = { ChangeableForDays: 3, AcceptPermanentLock: true };
    await deploy(config);
    takeWrites();
    lock()!.LockDate = new Date(Date.now() - DAY);
    await expect(deploy({ ...config, MinRetentionDays: 9 })).rejects.toThrow(
      "nobody can change it",
    );
    await expect(aws.destroy()).rejects.toThrow("nobody can remove it");
    expect(takeWrites()).toEqual([]);
  });

  it("removes a compliance lock before its date", async () => {
    await deploy({ ChangeableForDays: 3, AcceptPermanentLock: true });
    await aws.destroy();
    expect(lock()).toBeUndefined();
  });

  it("refuses to turn a compliance lock into a governance lock", async () => {
    await deploy({ ChangeableForDays: 3, AcceptPermanentLock: true });
    takeWrites();
    await expect(deploy()).rejects.toThrow("set ChangeableForDays back");
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to change a lock that someone else made permanent", async () => {
    await deploy({ MinRetentionDays: 7 });
    takeWrites();
    vaults.get("shop")!.lock = {
      MinRetentionDays: 8,
      LockDate: new Date(Date.now() + DAY),
    };
    await expect(deploy({ MinRetentionDays: 7 })).rejects.toThrow(
      "Remove the lock in AWS Backup before that date",
    );
    expect(takeWrites()).toEqual([]);
  });

  it("repairs a compliance lock that became a governance lock", async () => {
    const config = { ChangeableForDays: 3, AcceptPermanentLock: true };
    await deploy(config);
    vaults.get("shop")!.lock = {};
    await deploy(config);
    expect(lock()?.LockDate).toBeInstanceOf(Date);
  });

  it("refuses limits that exclude each other", async () => {
    await expect(
      deploy({ MinRetentionDays: 30, MaxRetentionDays: 7 }),
    ).rejects.toThrow("can't be more than MaxRetentionDays");
    expect(aws.writes()).toEqual([]);
  });

  it("says that the vault is missing", async () => {
    vaults.clear();
    await expect(deploy()).rejects.toThrow(
      "The backup vault shop doesn't exist",
    );
  });

  it("counts as gone when the vault is gone", async () => {
    await deploy();
    vaults.clear();
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual([]);
  });

  it("removes the lock before the vault, and keeps the vault if it can't", async () => {
    vaults.clear();
    await aws.deploy(() => {
      const vault = new BackupVault("vault", {
        config: { BackupVaultName: "shop" },
      });
      new BackupVaultLockConfiguration("lock", {
        config: {
          BackupVaultName: vault.outputRef("BackupVaultName"),
          ChangeableForDays: 3,
          AcceptPermanentLock: true,
        },
      });
    });
    takeWrites();
    const date = lock()!.LockDate!;
    lock()!.LockDate = new Date(Date.now() - DAY);
    await expect(aws.destroy()).rejects.toThrow("nobody can remove it");
    expect(takeWrites()).toEqual([]);
    lock()!.LockDate = date;
    await aws.destroy();
    expect(takeWrites()).toEqual([
      "DeleteBackupVaultLockConfiguration",
      "DeleteBackupVault",
    ]);
  });
});

describe("BackupVaultAccessPolicy", () => {
  const allow = (Principal: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: Principal },
        Action: ["backup:CopyIntoBackupVault"],
        Resource: "*",
      },
    ],
  });
  const ours = allow("123456789012");
  const deploy = (Policy: object = ours) =>
    aws.deploy(() => {
      new BackupVaultAccessPolicy("policy", {
        config: { BackupVaultName: "shop", Policy } as never,
      });
    });

  beforeEach(() => {
    vaults.set("shop", { tags: {} });
  });

  it("repairs drift, but ignores another form of the same policy", async () => {
    await deploy();
    takeWrites();
    const [statement] = ours.Statement;
    vaults.get("shop")!.policy = JSON.stringify({
      Statement: {
        ...statement,
        Principal: { AWS: "arn:aws:iam::123456789012:root" },
        Action: "backup:CopyIntoBackupVault",
      },
      Version: "2012-10-17",
    });
    await deploy();
    expect(takeWrites()).toEqual([]);
    vaults.get("shop")!.policy = JSON.stringify(allow("*"));
    await deploy();
    expect(JSON.parse(vaults.get("shop")!.policy!)).toEqual(ours);
    await aws.destroy();
    expect(vaults.get("shop")!.policy).toBeUndefined();
  });

  it("refuses a vault that has a policy, and keeps it", async () => {
    const theirs = JSON.stringify(allow("999999999999"));
    vaults.get("shop")!.policy = theirs;
    await expect(deploy()).rejects.toThrow("already has an access policy");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
    expect(vaults.get("shop")!.policy).toBe(theirs);
  });

  it("doesn't take over the policy of an interrupted create", async () => {
    afterWrite = () => {
      throw refusal("ServiceUnavailableException", 500);
    };
    await expect(deploy()).rejects.toThrow();
    afterWrite = () => {};
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual(["PutBackupVaultAccessPolicy"]);
  });

  it("counts as gone when the vault is gone", async () => {
    await deploy();
    vaults.clear();
    await aws.destroy();
    expect(vaults.size).toBe(0);
  });
});

describe("BackupVaultNotifications", () => {
  const reports = {
    BucketName: "reports",
    ExpectedBucketOwner: "123456789012",
    ResourceTypes: ["S3"],
  };
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new BackupVaultNotifications("events", {
        config: {
          BackupVaultName: "shop",
          SNSTopicArn: TopicArn,
          BackupVaultEvents: ["BACKUP_JOB_COMPLETED", "RESTORE_JOB_COMPLETED"],
          ...config,
        } as never,
      });
    });
  const live = () => vaults.get("shop")!.notifications;

  beforeEach(() => {
    vaults.set("shop", { tags: {} });
  });

  it("repairs drift, but ignores the order of the events", async () => {
    await deploy();
    takeWrites();
    live().BackupVaultEvents.reverse();
    await deploy();
    expect(takeWrites()).toEqual([]);
    live().BackupVaultEvents = ["COPY_JOB_FAILED"];
    await deploy();
    expect(live().BackupVaultEvents).toHaveLength(2);
    await aws.destroy();
    expect(live()).toBeUndefined();
  });

  it("refuses a vault that has notifications, and keeps them", async () => {
    vaults.get("shop")!.notifications = { SNSTopicArn: "arn:theirs" };
    await expect(deploy()).rejects.toThrow(
      "already has a notification configuration",
    );
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
  });

  it("sends back the reports that someone else set", async () => {
    await deploy();
    live().ReportsInS3 = reports;
    await deploy({ BackupVaultEvents: ["BACKUP_JOB_COMPLETED"] });
    expect(live()).toMatchObject({
      BackupVaultEvents: ["BACKUP_JOB_COMPLETED"],
      ReportsInS3: reports,
    });
  });

  it("refuses to remove the reports that config had", async () => {
    await deploy({ ReportsInS3: reports });
    takeWrites();
    await expect(deploy()).rejects.toThrow(
      "can't confirm that AWS Backup removes ReportsInS3",
    );
    expect(takeWrites()).toEqual([]);
  });
});
