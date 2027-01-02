import { afterEach, beforeEach, expect, it } from "vitest";
import {
  EFSBackupPolicy,
  EFSFileSystemPolicy,
  EFSLifecycleConfiguration,
} from "src/resources/efs";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const FileSystemId = "fs-0123456789abcdef0";
const arn = `arn:aws:elasticfilesystem:us-west-2:123456789012:file-system/${FileSystemId}`;

let exists: boolean;
let policy: string | undefined;
let transitions: object[];
let backup: string | undefined;
/** The states that the next reads return before `backup`. */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const answer = (run: (input: any) => unknown) => (input: any) => {
  expect(input.FileSystemId).toBe(FileSystemId);
  if (!exists) throw awsError("FileSystemNotFound", "", 404);
  return run(input);
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const busy = () => awsError("IncorrectFileSystemLifeCycleState", "Busy", 409);

beforeEach(() => {
  exists = true;
  policy = undefined;
  transitions = [];
  backup = undefined;
  states = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("efs", "EFSClient"),
    [EFSBackupPolicy, EFSFileSystemPolicy, EFSLifecycleConfiguration],
    {
      PutFileSystemPolicy: answer((input) => {
        failing("PutFileSystemPolicy");
        expect(input.BypassPolicyLockoutSafetyCheck).toBeUndefined();
        policy = input.Policy;
        failing("PutFileSystemPolicy:reply");
      }),
      DescribeFileSystemPolicy: answer(() => {
        if (!policy) throw awsError("PolicyNotFound", "", 404);
        return { FileSystemId, Policy: policy };
      }),
      DeleteFileSystemPolicy: answer(() => {
        failing("DeleteFileSystemPolicy");
        policy = undefined;
      }),
      PutLifecycleConfiguration: answer(({ LifecyclePolicies }) => {
        failing("PutLifecycleConfiguration");
        transitions = LifecyclePolicies;
      }),
      DescribeLifecycleConfiguration: answer(() => ({
        LifecyclePolicies: transitions,
      })),
      PutBackupPolicy: answer(({ BackupPolicy: { Status } }) => {
        failing("PutBackupPolicy");
        const before = backup;
        backup = Status;
        const changing = Status === "ENABLED" ? "ENABLING" : "DISABLING";
        states = [...(before ? [before] : []), changing, changing];
      }),
      DescribeBackupPolicy: answer(() => {
        if (!backup) throw awsError("PolicyNotFound", "", 404);
        return { BackupPolicy: { Status: states.shift() ?? backup } };
      }),
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

const document = {
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Deny" as const,
      Principal: "*" as const,
      Action: [
        "elasticfilesystem:ClientMount",
        "elasticfilesystem:ClientWrite",
      ],
      Resource: arn,
      Condition: { Bool: { "aws:SecureTransport": "false" } },
    },
  ],
};
type PolicyConfig = NonNullable<
  ConstructorParameters<typeof EFSFileSystemPolicy>[1]
>["config"];
const deployPolicy = (Policy: PolicyConfig["Policy"] = document) =>
  fake.deploy(() => {
    new EFSFileSystemPolicy("policy", { config: { FileSystemId, Policy } });
  });

it("sets a policy, and repairs only a real change", async () => {
  await deployPolicy();
  policy = JSON.stringify({
    Id: undefined,
    Statement: {
      ...document.Statement[0],
      Principal: { AWS: "*" },
      Action: [...document.Statement[0]!.Action].reverse(),
    },
    Version: document.Version,
  });
  await deployPolicy();
  expect(calls()).toEqual(["PutFileSystemPolicy"]);

  policy = policy.replace("Deny", "Allow");
  await deployPolicy();
  expect(JSON.parse(policy!)).toEqual(document);
  await deployPolicy({
    ...document,
    Statement: [{ ...document.Statement[0]!, Principal: { AWS: "1" } }],
  });
  expect(calls()).toEqual(["PutFileSystemPolicy", "PutFileSystemPolicy"]);
  await fake.destroy();
  expect(policy).toBeUndefined();
  expect(calls()).toEqual(["DeleteFileSystemPolicy"]);
});

it("keeps the policy of someone else", async () => {
  const other = '{"Version":"2012-10-17","Statement":[]}';
  policy = other;
  await expect(deployPolicy()).rejects.toThrow("already has a policy");
  await fake.destroy();
  expect(policy).toBe(other);
  expect(calls()).toEqual([]);

  // Nobody can tell who wrote a policy after a lost reply.
  policy = undefined;
  failures["PutFileSystemPolicy:reply"] = [
    awsError("InternalServerError", "", 500),
  ];
  await expect(deployPolicy()).rejects.toThrow();
  await expect(deployPolicy()).rejects.toThrow("already has a policy");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(policy).toBeDefined();
  expect(calls()).toEqual(["PutFileSystemPolicy"]);
});

it("reports a policy that EFS refuses, and records nothing", async () => {
  failures.PutFileSystemPolicy = [
    awsError("InvalidPolicyException", "This would lock you out"),
  ];
  await expect(deployPolicy()).rejects.toThrow("lock you out");
  expect(await fake.runtime.state.values()).toEqual([]);
});

it("needs a resource, and limits the length of a policy", async () => {
  const [{ Resource: _, ...statement }] = document.Statement as [any];
  await expect(
    deployPolicy({ ...document, Statement: [statement] }),
  ).rejects.toThrow("a Resource or NotResource");
  await expect(
    deployPolicy({ ...document, Id: "x".repeat(20_000) }),
  ).rejects.toThrow("20,000 characters");
  expect(calls()).toEqual([]);
});

type Transitions = NonNullable<
  ConstructorParameters<typeof EFSLifecycleConfiguration>[1]
>["config"]["LifecyclePolicies"];
const lifecycle = [
  { TransitionToIA: "AFTER_30_DAYS" },
  { TransitionToArchive: "AFTER_90_DAYS" },
] satisfies Transitions;
const deployLifecycle = (
  LifecyclePolicies: Transitions = lifecycle,
  id: string = FileSystemId,
) =>
  fake.deploy(() => {
    new EFSLifecycleConfiguration("lifecycle", {
      config: { FileSystemId: id, LifecyclePolicies },
    });
  });

it("sets, repairs and removes the transitions", async () => {
  await deployLifecycle();
  transitions = [...transitions].reverse();
  await deployLifecycle();
  expect(calls()).toEqual(["PutLifecycleConfiguration"]);
  transitions = [lifecycle[0]];
  await deployLifecycle();
  expect(transitions).toEqual(lifecycle);
  // Someone removed all of them.
  transitions = [];
  await deployLifecycle();
  expect(transitions).toEqual(lifecycle);
  await fake.destroy();
  expect(transitions).toEqual([]);
});

it("keeps the transitions of someone else", async () => {
  transitions = [{ TransitionToIA: "AFTER_7_DAYS" }];
  await expect(deployLifecycle()).rejects.toThrow("already has a lifecycle");
  await fake.destroy();
  expect(transitions).toHaveLength(1);
  expect(calls()).toEqual([]);
});

it.each<[Transitions, string]>([
  [[], "LifecyclePolicies"],
  [
    [{ TransitionToIA: "AFTER_7_DAYS" }, { TransitionToIA: "AFTER_30_DAYS" }],
    "at most once",
  ],
  [
    [
      { TransitionToIA: "AFTER_30_DAYS" },
      { TransitionToArchive: "AFTER_30_DAYS" },
    ],
    "later than TransitionToIA",
  ],
])("refuses transitions that EFS can't have: %#", async (list, message) => {
  await expect(deployLifecycle(list)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("accepts only the ID of a file system, and doesn't move", async () => {
  await expect(deployLifecycle(lifecycle, arn)).rejects.toThrow(
    "ID of a file system",
  );
  await deployLifecycle();
  calls();
  await expect(
    deployLifecycle(lifecycle, "fs-00000000000000000"),
  ).rejects.toThrow("can't move a lifecycle configuration");
  expect(calls()).toEqual([]);
});

const deployBackup = (Status: "ENABLED" | "DISABLED" = "ENABLED") =>
  fake.deploy(() => {
    new EFSBackupPolicy("backup", { config: { FileSystemId, Status } });
  });

it("turns backups on and off, and waits for each", async () => {
  await deployBackup();
  await deployBackup();
  expect(calls()).toEqual(["PutBackupPolicy"]);
  // Someone turned them off.
  backup = "DISABLED";
  await deployBackup();
  expect(backup).toBe("ENABLED");
  await deployBackup("DISABLED");
  await deployBackup();
  calls();
  await fake.destroy();
  expect(backup).toBe("DISABLED");
  expect(states).toEqual([]);
  expect(calls()).toEqual(["PutBackupPolicy"]);
}, 60_000);

it("never turns off the backups of someone else", async () => {
  backup = "ENABLED";
  for (const status of ["ENABLED", "DISABLED"] as const) {
    await expect(deployBackup(status)).rejects.toThrow("already on");
    await fake.destroy();
  }
  backup = "DISABLED";
  await deployBackup("DISABLED");
  calls();
  // Someone turns them on after this resource recorded that they are off.
  backup = "ENABLED";
  await fake.destroy();
  expect(backup).toBe("ENABLED");
  expect(calls()).toEqual([]);
});

const deployAll = (LifecyclePolicies: Transitions = lifecycle) =>
  fake.deploy(() => {
    new EFSFileSystemPolicy("policy", {
      config: { FileSystemId, Policy: document },
    });
    new EFSLifecycleConfiguration("lifecycle", {
      config: { FileSystemId, LifecyclePolicies },
    });
    new EFSBackupPolicy("backup", {
      config: { FileSystemId, Status: "ENABLED" },
    });
  });

it("waits while the file system changes, but not forever", async () => {
  failures = {
    PutFileSystemPolicy: [busy(), busy()],
    PutBackupPolicy: [busy()],
    PutLifecycleConfiguration: [busy()],
  };
  await deployAll();
  expect([JSON.parse(policy!), backup, transitions]).toEqual([
    document,
    "ENABLED",
    lifecycle,
  ]);
  failures.PutLifecycleConfiguration = Array.from({ length: 20 }, busy);
  await expect(deployAll([{ TransitionToIA: "AFTER_1_DAY" }])).rejects.toThrow(
    "Busy",
  );
}, 60_000);

it("deletes the settings of a file system that is gone", async () => {
  await deployAll();
  exists = false;
  await fake.destroy();
  expect(await fake.runtime.state.values()).toEqual([]);
});
