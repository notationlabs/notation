import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ECRRegistryPolicy,
  ECRRegistryScanningConfiguration,
  ECRReplicationConfiguration,
} from "src/resources/ecr";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const registryId = "123456789012";

let policy: string | undefined;
let scanning: { scanType: string; rules: any[] };
let rules: any[];
/** The error that the next write throws after it has worked. */
let lost: Error | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const NO_POLICY = "RegistryPolicyNotFoundException";
const answerWrite = <T>(output: T): T => {
  const error = lost;
  lost = undefined;
  if (error) throw error;
  return output;
};

beforeEach(() => {
  policy = undefined;
  scanning = { scanType: "BASIC", rules: [] };
  rules = [];
  lost = undefined;
  fake = fakeDeploys(
    sdkClient("ecr", "ECRClient"),
    [
      ECRRegistryPolicy,
      ECRRegistryScanningConfiguration,
      ECRReplicationConfiguration,
    ],
    {
      GetRegistryPolicy() {
        if (!policy) throw awsError(NO_POLICY);
        return { registryId, policyText: policy };
      },
      PutRegistryPolicy({ policyText }) {
        policy = policyText;
        return answerWrite({ registryId, policyText });
      },
      DeleteRegistryPolicy() {
        if (!policy) throw awsError(NO_POLICY);
        policy = undefined;
      },
      GetRegistryScanningConfiguration: () => ({
        registryId,
        scanningConfiguration: scanning,
      }),
      PutRegistryScanningConfiguration(input) {
        scanning = input as typeof scanning;
        return answerWrite({ registryScanningConfiguration: input });
      },
      DescribeRegistry: () => ({
        registryId,
        replicationConfiguration: { rules },
      }),
      PutReplicationConfiguration({ replicationConfiguration }) {
        rules = replicationConfiguration.rules;
        return answerWrite({ replicationConfiguration });
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("ECRRegistryPolicy", () => {
  const policyFor = (account: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Sid: "replicate",
        Effect: "Allow" as const,
        Principal: { AWS: `arn:aws:iam::${account}:root` },
        Action: ["ecr:CreateRepository", "ecr:ReplicateImage"],
        Resource: `arn:aws:ecr:us-west-2:${registryId}:repository/*`,
      },
    ],
  });
  const deploy = (account = "111122223333", id = "policy") =>
    fake.deploy(() => {
      new ECRRegistryPolicy(id, { config: { Policy: policyFor(account) } });
    });

  it("creates, changes and deletes the policy", async () => {
    await deploy();
    expect(calls()).toEqual(["PutRegistryPolicy"]);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy("444455556666");
    expect(calls()).toEqual(["PutRegistryPolicy"]);
    expect(policy).toContain("444455556666");
    await fake.destroy();
    expect(policy).toBeUndefined();
  });

  it("repairs what someone changed, and not another form of the same", async () => {
    await deploy();
    calls();
    const document = JSON.parse(policy!);
    document.Statement = document.Statement[0];
    document.Statement.Action.reverse();
    policy = JSON.stringify(document);
    await deploy();
    expect(calls()).toEqual([]);
    document.Statement.Principal = "*";
    policy = JSON.stringify(document);
    await deploy();
    expect(calls()).toEqual(["PutRegistryPolicy"]);
    expect(JSON.parse(policy!)).toEqual(policyFor("111122223333"));
  });

  it("writes the policy again after someone deleted it", async () => {
    await deploy();
    calls();
    policy = undefined;
    await deploy();
    expect(calls()).toEqual(["PutRegistryPolicy"]);
  });

  it("doesn't take over a policy, also not one of a lost create", async () => {
    policy = "{}";
    await expect(deploy()).rejects.toThrow("already has a policy");
    await fake.destroy();
    expect(calls()).toEqual([]);
    policy = undefined;

    lost = lostReply();
    await expect(deploy()).rejects.toThrow();
    expect(calls()).toEqual(["PutRegistryPolicy"]);
    await expect(deploy("444455556666")).rejects.toThrow(
      "already has a policy",
    );
    expect(calls()).toEqual([]);
  });

  it("writes one policy if the code has two", async () => {
    await expect(
      fake.deploy(() => {
        for (const account of ["111122223333", "444455556666"]) {
          new ECRRegistryPolicy(account, {
            config: { Policy: policyFor(account) },
          });
        }
      }),
    ).rejects.toThrow("already has a policy");
    expect(calls()).toEqual(["PutRegistryPolicy"]);
  });
});

describe("ECRRegistryScanningConfiguration", () => {
  type Config = ConstructorParameters<
    typeof ECRRegistryScanningConfiguration
  >[1]["config"];
  const onPush = (...filters: string[]) => ({
    scanFrequency: "SCAN_ON_PUSH" as const,
    repositoryFilters: filters.map((filter) => ({
      filter,
      filterType: "WILDCARD" as const,
    })),
  });
  const base: Config = { ScanType: "BASIC", Rules: [onPush("shop/*", "web")] };
  const deploy = (config = base) =>
    fake.deploy(() => {
      new ECRRegistryScanningConfiguration("scanning", { config });
    });

  it("creates and changes the setting, and then sets the default", async () => {
    await deploy();
    expect(calls()).toEqual(["PutRegistryScanningConfiguration"]);
    await deploy({ ...base, ScanType: "ENHANCED" });
    expect(scanning.scanType).toBe("ENHANCED");
    await fake.destroy();
    expect(scanning).toEqual({ scanType: "BASIC", rules: [] });
  });

  it("ignores the order of the filters, and repairs a rule", async () => {
    await deploy();
    calls();
    scanning.rules = [onPush("web", "shop/*")];
    await deploy();
    expect(calls()).toEqual([]);
    scanning.rules = [onPush("web")];
    await deploy();
    expect(scanning.rules).toEqual(base.Rules);
    scanning.rules = [];
    await deploy();
    expect(scanning.rules).toEqual(base.Rules);
  });

  it("changes only the default", async () => {
    for (const theirs of [
      { scanType: "ENHANCED", rules: [] },
      { scanType: "BASIC", rules: [onPush("*")] },
    ]) {
      scanning = theirs;
      await expect(deploy()).rejects.toThrow(
        "already has a scanning configuration",
      );
      await fake.destroy();
      expect(scanning).toBe(theirs);
    }
    expect(calls()).toEqual([]);
  });

  it("writes nothing to delete the default", async () => {
    await deploy({ ScanType: "BASIC", Rules: [] });
    calls();
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("needs a rule for enhanced scanning", async () => {
    await expect(deploy({ ScanType: "ENHANCED", Rules: [] })).rejects.toThrow(
      "needs a rule",
    );
    expect(calls()).toEqual([]);
  });
});

describe("ECRReplicationConfiguration", () => {
  type Config = ConstructorParameters<
    typeof ECRReplicationConfiguration
  >[1]["config"];
  const to = (...regions: string[]) => ({
    Rules: [
      { destinations: regions.map((region) => ({ region, registryId })) },
    ],
  });
  const deploy = (config = to("eu-west-1", "eu-north-1")) =>
    fake.deploy(() => {
      new ECRReplicationConfiguration("replication", { config });
    });

  it("creates and changes the rules, and then empties the list", async () => {
    await deploy();
    expect(calls()).toEqual(["PutReplicationConfiguration"]);
    await deploy(to("eu-west-1"));
    expect(rules).toEqual(to("eu-west-1").Rules);
    calls();
    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      [
        "PutReplicationConfiguration",
        { replicationConfiguration: { rules: [] } },
      ],
    ]);
  });

  it("ignores the order and what is off, and repairs a rule", async () => {
    await deploy();
    calls();
    rules = [
      {
        ...to("eu-north-1", "eu-west-1").Rules[0],
        deleteReplication: { enabled: false },
      },
    ];
    await deploy();
    expect(calls()).toEqual([]);
    rules[0].deleteReplication.enabled = true;
    await deploy();
    expect(calls()).toEqual(["PutReplicationConfiguration"]);
    rules = [];
    await deploy();
    expect(calls()).toEqual(["PutReplicationConfiguration"]);
  });

  it("doesn't take over rules, also not those of a lost create", async () => {
    rules = [...to("us-east-1").Rules];
    await expect(deploy()).rejects.toThrow("already has replication rules");
    rules = [];
    lost = lostReply();
    await expect(deploy()).rejects.toThrow();
    calls();
    await expect(deploy()).rejects.toThrow("already has replication rules");
    expect(calls()).toEqual([]);
  });

  it("destroys rules that are already gone", async () => {
    await deploy();
    calls();
    rules = [];
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});
