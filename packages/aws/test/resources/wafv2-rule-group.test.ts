import { sources } from "@notation/std/resources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WAFV2LoggingConfiguration,
  WAFV2PermissionPolicy,
  WAFV2RuleGroup,
  type WAFV2LoggingConfigurationSchema,
  type WAFV2PermissionPolicyDocument,
  type WAFV2RuleGroupCreateParams,
} from "src/resources/wafv2";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const Id = "11111111-2222-3333-4444-555555555555";
const groupArn = (name: string) =>
  `arn:aws:wafv2:us-east-1:123456789012:regional/rulegroup/${name}/${Id}`;
const aclArn = `arn:aws:wafv2:us-east-1:123456789012:regional/webacl/shop/${Id}`;
const logArn =
  "arn:aws:logs:us-east-1:123456789012:log-group:aws-waf-logs-shop";

let groups: Map<
  string,
  { settings: any; lock: number; tags: Map<string, any> }
>;
let logging: Record<string, any> | undefined;
let policy: string | undefined;
/** Errors of the next calls. */
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("WAFNonexistentItemException");
const find = (name: string) => {
  const found = groups.get(name);
  if (!found) throw missing();
  return found;
};
const byArn = (arn: string) => find(arn.split("/").at(-2)!);
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const locked = ({ Name, LockToken }: { Name: string; LockToken: string }) => {
  const found = find(Name);
  if (LockToken !== `lock-${found.lock}`) {
    throw awsError("WAFOptimisticLockException");
  }
  return found;
};

beforeEach(() => {
  groups = new Map();
  logging = undefined;
  policy = undefined;
  failures = {};
  vi.stubEnv("TOKEN", "hunter2");
  fake = fakeDeploys(
    sdkClient("wafv2", "WAFV2Client"),
    [WAFV2RuleGroup, WAFV2LoggingConfiguration, WAFV2PermissionPolicy],
    {
      CreateRuleGroup({ Name, Scope: _, Tags = [], ...settings }) {
        if (groups.has(Name)) throw awsError("WAFDuplicateItemException");
        groups.set(Name, {
          settings,
          lock: 1,
          tags: new Map(Tags.map(({ Key, Value }: any) => [Key, Value])),
        });
        failing("CreateRuleGroup");
        return { Summary: { Id, Name, ARN: groupArn(Name) } };
      },
      GetRuleGroup({ Name }) {
        const { settings, lock } = find(Name);
        return {
          LockToken: `lock-${lock}`,
          RuleGroup: {
            ...settings,
            Id,
            Name,
            ARN: groupArn(Name),
            LabelNamespace: `awswaf:123456789012:rulegroup:${Name}:`,
          },
        };
      },
      UpdateRuleGroup(input) {
        failing("UpdateRuleGroup");
        const {
          Id: _id,
          Name: _name,
          Scope: _,
          LockToken: _l,
          ...rest
        } = input;
        const found = locked(input);
        found.settings = { Capacity: found.settings.Capacity, ...rest };
        found.lock++;
      },
      DeleteRuleGroup(input) {
        locked(input);
        failing("DeleteRuleGroup");
        groups.delete(input.Name);
      },
      ListTagsForResource: ({ ResourceARN }) => ({
        TagInfoForResource: {
          TagList: [...byArn(ResourceARN).tags].map(([Key, Value]) => ({
            Key,
            Value,
          })),
        },
      }),
      TagResource({ ResourceARN, Tags }) {
        for (const { Key, Value } of Tags) {
          byArn(ResourceARN).tags.set(Key, Value);
        }
      },
      UntagResource({ ResourceARN, TagKeys }) {
        for (const key of TagKeys) byArn(ResourceARN).tags.delete(key);
      },
      GetLoggingConfiguration() {
        if (!logging) throw missing();
        return { LoggingConfiguration: logging };
      },
      PutLoggingConfiguration({ LoggingConfiguration }) {
        failing("PutLoggingConfiguration");
        logging = { ManagedByFirewallManager: false, ...LoggingConfiguration };
        return { LoggingConfiguration: logging };
      },
      DeleteLoggingConfiguration() {
        if (!logging) throw missing();
        logging = undefined;
      },
      GetPermissionPolicy() {
        if (!policy) throw missing();
        return { Policy: policy };
      },
      PutPermissionPolicy({ Policy }) {
        failing("PutPermissionPolicy");
        policy = Policy;
      },
      DeletePermissionPolicy() {
        if (!policy) throw missing();
        policy = undefined;
      },
    },
  );
  vi.stubEnv("AWS_REGION", "us-east-1");
});
afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const metrics = (MetricName: string) => ({
  MetricName,
  CloudWatchMetricsEnabled: true,
  SampledRequestsEnabled: true,
});

describe("WAFV2RuleGroup", () => {
  type Config = WAFV2RuleGroupCreateParams;
  const match = (FieldToMatch: object, SearchString: unknown = "/admin") =>
    ({
      Name: "admin",
      Priority: 1,
      Action: { Block: {} },
      VisibilityConfig: metrics("admin"),
      Statement: {
        ByteMatchStatement: {
          SearchString,
          PositionalConstraint: "STARTS_WITH",
          FieldToMatch,
          TextTransformations: [{ Priority: 0, Type: "NONE" }],
        },
      },
    }) as NonNullable<Config["Rules"]>[number];
  const config: Config = {
    Name: "shop",
    Scope: "REGIONAL",
    Capacity: 100,
    VisibilityConfig: metrics("shop"),
    Rules: [match({ UriPath: {} })],
    Tags: { team: "shop" },
  };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(() => {
      new WAFV2RuleGroup("rules", { config: { ...config, ...changes } });
    });

  it("creates a rule group, and then sees no difference", async () => {
    await deploy();
    const [[call, input]] = fake.takeWrites() as [[string, any]];
    expect(call).toBe("CreateRuleGroup");
    expect(input).toMatchObject({ Name: "shop", Capacity: 100 });
    expect(input.Description).toBeUndefined();
    const { SearchString } = input.Rules[0].Statement.ByteMatchStatement;
    expect(Buffer.from(SearchString).toString()).toBe("/admin");
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("sends all settings again, with the ones that it doesn't manage", async () => {
    await deploy();
    const live = groups.get("shop")!;
    live.settings.MonetizationConfig = { CurrencyMode: "TEST" };
    fake.takeWrites();
    await deploy({ Description: "The rules", Tags: { owner: "me" } });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateRuleGroup",
        expect.objectContaining({
          Id,
          LockToken: "lock-1",
          Description: "The rules",
          Rules: [expect.objectContaining({ Name: "admin" })],
          VisibilityConfig: metrics("shop"),
          MonetizationConfig: { CurrencyMode: "TEST" },
        }),
      ],
      ["UntagResource", expect.objectContaining({ TagKeys: ["team"] })],
      [
        "TagResource",
        expect.objectContaining({ Tags: [{ Key: "owner", Value: "me" }] }),
      ],
    ]);
  });

  it("repairs a rule that someone weakened", async () => {
    await deploy();
    groups.get("shop")!.settings.Rules[0].Action = { Count: {} };
    fake.takeWrites();
    // Someone else changes the group once more before the update.
    failures.UpdateRuleGroup = [awsError("WAFOptimisticLockException")];
    await deploy();
    expect(calls()).toEqual(["UpdateRuleGroup", "UpdateRuleGroup"]);
    expect(groups.get("shop")!.settings.Rules[0].Action).toEqual({ Block: {} });
  });

  it("never takes over or deletes a group that it didn't create", async () => {
    groups.set("shop", { settings: {}, lock: 1, tags: new Map() });
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(groups.size).toBe(1);

    // The answer to a create gets lost, so nobody knows whose the group is.
    groups.clear();
    failures.CreateRuleGroup = [awsError("WAFInternalErrorException", "", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy().catch(() => {});
    expect(groups.size).toBe(1);
  });

  it.each([{ Name: "other" }, { Capacity: 200 }, { Scope: "CLOUDFRONT" }])(
    "refuses to replace the group for %j",
    async (change) => {
      await deploy();
      fake.takeWrites();
      await expect(deploy(change as Partial<Config>)).rejects.toThrow();
      expect(calls()).toEqual([]);
    },
  );

  it("waits for web ACLs to release the group", async () => {
    await deploy();
    const inUse = () => awsError("WAFAssociatedItemException");
    failures.DeleteRuleGroup = Array.from({ length: 20 }, inUse);
    await expect(fake.destroy()).rejects.toThrow("still uses the rule group");
    expect(groups.size).toBe(1);
    failures.DeleteRuleGroup = [inUse()];
    await fake.destroy();
    expect(groups.size).toBe(0);
  });

  it("keeps secrets out of the rules and the state", async () => {
    const secretHeader = { SingleHeader: { Name: "x-origin-verify" } };
    await expect(
      deploy({ Rules: [match(secretHeader, "hunter2")] }),
    ).rejects.toThrow("holds no secret");
    await expect(
      fake.deploy(() => {
        const token = new sources.Env("token", {
          config: { key: "TOKEN", version: "1" },
        });
        const Rules = [
          match({ UriPath: {} }, token.credentials.value as never),
        ];
        new WAFV2RuleGroup("rules", { config: { ...config, Rules } });
      }),
    ).rejects.toThrow(/can't take a credential/);
    expect(calls()).toEqual([]);

    // Someone adds one outside Notation.
    await deploy();
    groups
      .get("shop")!
      .settings.Rules.push(match(secretHeader, Buffer.from("hunter2")));
    failures.UpdateRuleGroup = [awsError("WAFInvalidParameterException")];
    await deploy().catch(() => {});
    const known = [await fake.runtime.state.values(), fake.events];
    expect(JSON.stringify(known)).not.toContain("hunter2");
  });
});

describe("WAFV2LoggingConfiguration", () => {
  type Config = WAFV2LoggingConfigurationSchema["CreateParams"];
  const config: Config = {
    ResourceArn: aclArn,
    LogDestinationConfigs: [logArn],
    RedactedFields: [{ SingleHeader: { Name: "authorization" } }],
  };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(() => {
      new WAFV2LoggingConfiguration("logs", {
        config: { ...config, ...changes },
      });
    });
  const filter = {
    DefaultBehavior: "DROP",
    Filters: [
      {
        Behavior: "KEEP",
        Requirement: "MEETS_ANY",
        Conditions: [{ ActionCondition: { Action: "BLOCK" } }],
      },
    ],
  } satisfies Config["LoggingFilter"];

  it("turns logging on, changes it and turns it off", async () => {
    await deploy();
    expect(fake.takeWrites()).toEqual([
      [
        "PutLoggingConfiguration",
        {
          LoggingConfiguration: {
            ...config,
            LoggingFilter: undefined,
            LogType: "WAF_LOGS",
            LogScope: "CUSTOMER",
          },
        },
      ],
    ]);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy({ LoggingFilter: filter });
    expect(logging).toMatchObject({ ...config, LoggingFilter: filter });
    await deploy();
    expect(logging!.LoggingFilter).toBeUndefined();
    await fake.destroy();
    expect(logging).toBeUndefined();
  });

  it("keeps a filter that it doesn't manage", async () => {
    await deploy();
    logging!.LoggingFilter = filter;
    await deploy({ RedactedFields: [{ QueryString: {} }] });
    expect(logging).toMatchObject({
      RedactedFields: [{ QueryString: {} }],
      LoggingFilter: filter,
    });
  });

  it("waits until AWS WAF finds a new web ACL", async () => {
    failures.PutLoggingConfiguration = [
      missing(),
      awsError("WAFServiceLinkedRoleErrorException"),
    ];
    await deploy();
    expect(calls()).toHaveLength(3);
  });

  it("never changes a configuration of someone else", async () => {
    logging = { ...config, LogDestinationConfigs: ["theirs"] };
    await expect(deploy()).rejects.toThrow("already has a logging");
    await fake.destroy();
    expect(calls()).toEqual([]);

    logging = undefined;
    await deploy();
    fake.takeWrites();
    logging = { ...config, ManagedByFirewallManager: true };
    await expect(deploy({ RedactedFields: [] })).rejects.toThrow(
      "Firewall Manager now manages",
    );
    await expect(fake.destroy()).rejects.toThrow(
      "Firewall Manager now manages",
    );
    expect(calls()).toEqual([]);
  });

  it.each([[], [logArn, logArn], ["arn:aws:s3:::logs"], [`${logArn}:*`]])(
    "refuses the destinations %j, %j",
    async (...arns) => {
      await expect(
        deploy({ LogDestinationConfigs: arns as string[] }),
      ).rejects.toThrow("Expected");
      expect(calls()).toEqual([]);
    },
  );
});

describe("WAFV2PermissionPolicy", () => {
  type Document = WAFV2PermissionPolicyDocument;
  const ResourceArn = groupArn("shop");
  const document = (account: string): Document => ({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { AWS: account },
        Action: [
          "wafv2:CreateWebACL",
          "wafv2:UpdateWebACL",
          "wafv2:PutFirewallManagerRuleGroups",
        ],
      },
    ],
  });
  const deploy = (Policy: unknown = document("111122223333")) =>
    fake.deploy(() => {
      new WAFV2PermissionPolicy("share", {
        config: { ResourceArn, Policy: Policy as Document },
      });
    });

  it("shares a rule group, and changes and removes the policy", async () => {
    await deploy();
    expect(calls()).toEqual(["PutPermissionPolicy"]);
    // AWS can return an account as its root user.
    policy = policy!.replace(
      '"111122223333"',
      '["arn:aws:iam::111122223333:root"]',
    );
    await deploy();
    expect(calls()).toEqual([]);
    await deploy(document("444455556666"));
    expect(JSON.parse(policy!)).toEqual(document("444455556666"));
    await fake.destroy();
    expect(policy).toBeUndefined();
  });

  it("never changes a policy of someone else", async () => {
    policy = JSON.stringify(document("444455556666"));
    await expect(deploy()).rejects.toThrow("already has a policy");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  const [statement] = document("111122223333").Statement;
  it.each([
    { ...statement, Resource: "*" },
    { ...statement, Effect: "Deny" },
    { ...statement, Principal: { AWS: "*" } },
    { ...statement, Action: ["wafv2:*"] },
    { ...statement, Action: ["wafv2:CreateWebACL"] },
  ])("refuses the statement %j", async (other) => {
    await expect(
      deploy({ Version: "2012-10-17", Statement: [other] }),
    ).rejects.toThrow();
    expect(calls()).toEqual([]);
  });
});
