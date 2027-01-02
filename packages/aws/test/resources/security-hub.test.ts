import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SecurityHubAutomationRule,
  SecurityHubConfigurationPolicyAssociation,
  SecurityHubHub,
  SecurityHubStandard,
} from "src/resources/securityhub";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const HUB = "arn:aws:securityhub:us-west-2:123456789012:hub/default";
const CIS = "arn:aws:securityhub:::ruleset/cis/v/1.2.0";
const RULE = "arn:aws:securityhub:us-west-2:123456789012:automation-rule/1";

type Live = Record<string, any> | undefined;
let hub: Live;
/** What AWS answers about a hub that is off. */
let offError: () => Error;
let standard: Live;
/** The states that the next reads return before the last one, which stays. */
let states: string[];
let association: Live;
let clock: number;
let rules: Record<string, any>[];
/** Why the next call, by its name, does nothing for a rule. */
let unprocessed: Record<string, string>;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
/** Errors that come after the call took effect. */
let lost: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (from: Record<string, Error[]>, call: string) => {
  const error = from[call]?.shift();
  if (error) throw error;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const nextState = () => (states.length > 1 ? states.shift()! : states[0]!);
const liveHub = () => {
  if (!hub) throw offError();
  return hub;
};
const notFound = () => awsError("ResourceNotFoundException", "Not found", 404);
const problem = (call: string) => {
  const ErrorMessage = unprocessed[call];
  delete unprocessed[call];
  return (
    ErrorMessage && {
      UnprocessedAutomationRules: [
        { RuleArn: RULE, ErrorCode: 400, ErrorMessage },
      ],
    }
  );
};

beforeEach(() => {
  hub = undefined;
  offError = () =>
    awsError(
      "InvalidAccessException",
      "Account 123456789012 is not subscribed to AWS Security Hub",
      401,
    );
  standard = undefined;
  states = [];
  association = undefined;
  clock = 0;
  rules = [];
  unprocessed = {};
  tags = {};
  failures = {};
  lost = {};
  fake = fakeDeploys(
    sdkClient("securityhub", "SecurityHubClient"),
    [
      SecurityHubAutomationRule,
      SecurityHubConfigurationPolicyAssociation,
      SecurityHubHub,
      SecurityHubStandard,
    ],
    {
      EnableSecurityHub({ ControlFindingGenerator, Tags }) {
        if (hub) throw awsError("ResourceConflictException", "Already on", 409);
        hub = {
          HubArn: HUB,
          SubscribedAt: "2027-01-01T00:00:00Z",
          AutoEnableControls: true,
          ControlFindingGenerator:
            ControlFindingGenerator ?? "SECURITY_CONTROL",
        };
        Object.assign(tags, Tags);
        fail(lost, "EnableSecurityHub");
      },
      DescribeHub: () => liveHub(),
      UpdateSecurityHubConfiguration(input) {
        fail(failures, "UpdateSecurityHubConfiguration");
        Object.assign(liveHub(), defined(input));
      },
      DisableSecurityHub() {
        liveHub();
        hub = undefined;
      },
      GetEnabledStandards() {
        if (standard && states[0] === "GONE") standard = undefined;
        if (!standard) return { StandardsSubscriptions: [] };
        return {
          StandardsSubscriptions: [
            {
              ...standard,
              StandardsStatus: nextState(),
              StandardsStatusReason: {
                StatusReasonCode: "NO_AVAILABLE_CONFIGURATION_RECORDER",
              },
            },
          ],
        };
      },
      BatchEnableStandards({ StandardsSubscriptionRequests: [request] }) {
        standard = {
          ...request,
          StandardsSubscriptionArn: `${HUB}/subscription/cis`,
        };
        if (states.length === 0) states = ["PENDING", "PENDING", "READY"];
        return { StandardsSubscriptions: [standard] };
      },
      BatchDisableStandards() {
        states = ["READY", "DELETING", "GONE"];
      },
      GetConfigurationPolicyAssociation() {
        if (!association || states[0] === "GONE") {
          association = undefined;
          throw notFound();
        }
        return { ...association, AssociationStatus: nextState() };
      },
      StartConfigurationPolicyAssociation({
        ConfigurationPolicyIdentifier,
        Target,
      }) {
        association = {
          ConfigurationPolicyId:
            ConfigurationPolicyIdentifier.split("/").at(-1),
          TargetId: Object.values(Target)[0],
          AssociationType: "APPLIED",
          AssociationStatusMessage: "The account is suspended.",
          UpdatedAt: new Date(++clock * 1000),
        };
        if (states.length < 2) states = ["PENDING", "SUCCESS"];
      },
      StartConfigurationPolicyDisassociation() {
        states = ["SUCCESS", "PENDING", "GONE"];
      },
      // In two pages, so that deploy has to go through them.
      ListAutomationRules: ({ NextToken }) =>
        NextToken
          ? { AutomationRulesMetadata: rules }
          : { AutomationRulesMetadata: [], NextToken: "2" },
      CreateAutomationRule({ Tags, ...rule }) {
        rules.push({
          RuleStatus: "ENABLED",
          IsTerminal: false,
          ...defined(rule),
          RuleArn: RULE,
        });
        Object.assign(tags, Tags);
        fail(lost, "CreateAutomationRule");
        return { RuleArn: RULE };
      },
      BatchGetAutomationRules({ AutomationRulesArns: [arn] }) {
        return (
          problem("BatchGetAutomationRules") || {
            Rules: rules.filter(({ RuleArn }) => RuleArn === arn),
          }
        );
      },
      BatchUpdateAutomationRules({
        UpdateAutomationRulesRequestItems: [{ RuleArn, ...rule }],
      }) {
        const refused = problem("BatchUpdateAutomationRules");
        if (refused) return refused;
        Object.assign(rules[0]!, defined(rule));
        return { ProcessedAutomationRules: [RuleArn] };
      },
      BatchDeleteAutomationRules({ AutomationRulesArns: [arn] }) {
        const refused = problem("BatchDeleteAutomationRules");
        if (refused) return refused;
        rules = rules.filter(({ RuleArn }) => RuleArn !== arn);
        return { ProcessedAutomationRules: [arn] };
      },
      ListTagsForResource: () => ({ Tags: tags }),
      TagResource: ({ Tags }) => void Object.assign(tags, Tags),
      UntagResource({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () =>
  fake
    .takeWrites()
    .map(([call]) => call)
    // A read, in spite of its name.
    .filter((call) => call !== "BatchGetAutomationRules");

type ConfigOf<Class extends new (id: string, options: any) => unknown> =
  NonNullable<ConstructorParameters<Class>[1]>["config"];

describe("SecurityHubHub", () => {
  const deploy = (config: ConfigOf<typeof SecurityHubHub> = {}) =>
    fake.deploy(() => {
      new SecurityHubHub("hub", { config });
    });
  const full = {
    EnableDefaultStandards: false,
    AutoEnableControls: false,
    ControlFindingGenerator: "SECURITY_CONTROL",
    Tags: { team: "shop" },
  } as const;

  it("turns on the hub, and then changes nothing", async () => {
    await deploy(full);
    expect(fake.takeWrites()).toEqual([
      [
        "EnableSecurityHub",
        {
          EnableDefaultStandards: false,
          ControlFindingGenerator: "SECURITY_CONTROL",
          Tags: { team: "shop" },
        },
      ],
      ["UpdateSecurityHubConfiguration", { AutoEnableControls: false }],
    ]);
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("also knows the other answers of a hub that is off", async () => {
    offError = notFound;
    await deploy();
    await fake.destroy();
    offError = () => awsError("InvalidAccessException", "Something else", 401);
    await deploy();
    expect(hub).toBeDefined();
  });

  it("sends back the setting that config leaves out", async () => {
    await deploy({ ControlFindingGenerator: "SECURITY_CONTROL" });
    hub!.AutoEnableControls = false;
    calls();
    await deploy({ ControlFindingGenerator: "STANDARD_CONTROL" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateSecurityHubConfiguration",
        {
          AutoEnableControls: false,
          ControlFindingGenerator: "STANDARD_CONTROL",
        },
      ],
    ]);
  });

  it("repairs a changed setting, and changes tags", async () => {
    await deploy(full);
    hub!.AutoEnableControls = true;
    await deploy(full);
    await deploy({ ...full, Tags: { owner: "me" } });
    expect(hub!.AutoEnableControls).toBe(false);
    expect(tags).toEqual({ owner: "me" });
  });

  it("doesn't take over a hub, also not one of a lost create", async () => {
    lost.EnableSecurityHub = [
      awsError("InternalException", "Server error", 500),
      awsError("InternalException", "Server error", 500),
    ];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(hub).toBeDefined();
    expect(calls()).not.toContain("DisableSecurityHub");
  });

  it("keeps the hub when the second call fails, and repeats the call", async () => {
    failures.UpdateSecurityHubConfiguration = [
      awsError("AccessDeniedException", "Not allowed", 403),
    ];
    await expect(deploy(full)).rejects.toThrow(/AWS created the .*Not allowed/);
    calls();
    await deploy(full);
    expect(calls()).toEqual(["UpdateSecurityHubConfiguration"]);
  });

  it("refuses to remove a setting, and to change the default standards", async () => {
    await deploy(full);
    calls();
    await expect(
      deploy({ ...full, AutoEnableControls: undefined }),
    ).rejects.toThrow("removes AutoEnableControls");
    await expect(
      deploy({ ...full, EnableDefaultStandards: true }),
    ).rejects.toThrow("only counts when deploy turns on");
    expect(calls()).toEqual([]);
  });

  it("doesn't take an account without permission for a hub that is off", async () => {
    await deploy();
    const arn = hub!.HubArn;
    hub = undefined;
    offError = () => awsError("InvalidAccessException", "No permission", 401);
    await expect(deploy()).rejects.toThrow("No permission");
    await expect(fake.destroy()).rejects.toThrow("No permission");
    hub = { HubArn: arn };
    await fake.destroy();
    expect(hub).toBeUndefined();
  });

  it("succeeds when someone else turned off the hub", async () => {
    await deploy();
    hub = undefined;
    await fake.destroy();
  });
});

describe("SecurityHubStandard", () => {
  const deploy = (config: ConfigOf<typeof SecurityHubStandard>) =>
    fake.deploy(() => {
      new SecurityHubStandard("cis", { config });
    });

  it("waits for the standard, and then changes nothing", async () => {
    await deploy({ StandardsArn: CIS });
    expect(states).toEqual(["READY"]);
    await deploy({ StandardsArn: CIS });
    expect(calls()).toEqual(["BatchEnableStandards"]);
  });

  it("waits until the standard is off", async () => {
    await deploy({ StandardsArn: CIS });
    calls();
    await fake.destroy();
    expect(standard).toBeUndefined();
    expect(calls()).toEqual(["BatchDisableStandards"]);
  });

  it("doesn't take over a standard that is on", async () => {
    standard = { StandardsArn: CIS, StandardsSubscriptionArn: "theirs" };
    states = ["READY"];
    await expect(deploy({ StandardsArn: CIS })).rejects.toThrow(
      "Refusing to take over",
    );
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("says why a standard is incomplete, keeps it, and can turn it off", async () => {
    states = ["PENDING", "INCOMPLETE"];
    await expect(deploy({ StandardsArn: CIS })).rejects.toThrow(
      /INCOMPLETE .*NO_AVAILABLE_CONFIGURATION_RECORDER/,
    );
    await expect(deploy({ StandardsArn: CIS })).rejects.toThrow("INCOMPLETE");
    expect(calls()).toEqual(["BatchEnableStandards"]);
    states = ["READY"];
    await deploy({ StandardsArn: CIS });
    await fake.destroy();
    expect(calls()).toEqual(["BatchDisableStandards"]);
  });

  it("refuses another standard", async () => {
    await deploy({ StandardsArn: CIS });
    calls();
    await expect(deploy({ StandardsArn: "other" })).rejects.toThrow(
      "AWS can't change StandardsArn",
    );
    expect(calls()).toEqual([]);
  });
});

describe("SecurityHubConfigurationPolicyAssociation", () => {
  const config = {
    Target: { OrganizationalUnitId: "ou-1" },
    ConfigurationPolicyIdentifier: "one",
  };
  const deploy = (
    options: ConfigOf<typeof SecurityHubConfigurationPolicyAssociation>,
  ) =>
    fake.deploy(() => {
      new SecurityHubConfigurationPolicyAssociation("all", { config: options });
    });

  it("waits for the policy, and then changes nothing", async () => {
    await deploy(config);
    expect(states).toEqual(["SUCCESS"]);
    await deploy(config);
    expect(fake.takeWrites()).toEqual([
      ["StartConfigurationPolicyAssociation", config],
    ]);
  });

  it("knows a policy by its ARN", async () => {
    const byArn = {
      ...config,
      ConfigurationPolicyIdentifier:
        "arn:aws:securityhub:us-west-2:123456789012:configuration-policy/one",
    };
    await deploy(byArn);
    await deploy(byArn);
    expect(calls()).toEqual(["StartConfigurationPolicyAssociation"]);
  });

  it("applies another policy, and waits for it", async () => {
    await deploy(config);
    await deploy({ ...config, ConfigurationPolicyIdentifier: "two" });
    expect(association!.ConfigurationPolicyId).toBe("two");
    expect(states).toEqual(["SUCCESS"]);
    expect(calls()).toHaveLength(2);
  });

  it("repairs a policy that someone changed", async () => {
    await deploy(config);
    association!.ConfigurationPolicyId = "theirs";
    await deploy(config);
    expect(association!.ConfigurationPolicyId).toBe("one");
  });

  it("applies the policy itself where a target inherits one", async () => {
    association = {
      ConfigurationPolicyId: "one",
      AssociationType: "INHERITED",
    };
    states = ["SUCCESS"];
    await deploy(config);
    expect(association.AssociationType).toBe("APPLIED");
  });

  it("doesn't take over a policy", async () => {
    association = { ConfigurationPolicyId: "one", AssociationType: "APPLIED" };
    states = ["SUCCESS"];
    await expect(deploy(config)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("says why a policy failed, and applies it again", async () => {
    states = ["PENDING", "FAILED"];
    association = undefined;
    await expect(deploy(config)).rejects.toThrow("The account is suspended.");
    calls();
    await deploy(config);
    expect(calls()).toEqual(["StartConfigurationPolicyAssociation"]);
    expect(states).toEqual(["SUCCESS"]);
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("says why an update failed, and repeats it", async () => {
    await deploy(config);
    const other = { ...config, ConfigurationPolicyIdentifier: "two" };
    // The first read is the one before the update.
    states = ["SUCCESS", "SUCCESS", "PENDING", "FAILED"];
    await expect(deploy(other)).rejects.toThrow("The account is suspended.");
    await deploy(other);
    expect(states).toEqual(["SUCCESS"]);
  });

  it("waits until the policy is gone, and refuses another target", async () => {
    await deploy(config);
    calls();
    await expect(
      deploy({ ...config, Target: { AccountId: "123456789012" } }),
    ).rejects.toThrow("belongs to its Target");
    await fake.destroy();
    expect(association).toBeUndefined();
    expect(calls()).toEqual(["StartConfigurationPolicyDisassociation"]);
  });
});

describe("SecurityHubAutomationRule", () => {
  type Config = ConfigOf<typeof SecurityHubAutomationRule>;
  const base = {
    RuleName: "quiet",
    Description: "Hides what the sandbox finds",
    RuleOrder: 1,
    Criteria: {
      AwsAccountId: [{ Value: "123456789012", Comparison: "EQUALS" }],
    },
    Actions: [
      {
        Type: "FINDING_FIELDS_UPDATE",
        FindingFieldsUpdate: { Workflow: { Status: "SUPPRESSED" } },
      },
    ],
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new SecurityHubAutomationRule("quiet", { config });
    });

  it("creates a rule, and then changes nothing", async () => {
    const config = { ...base, IsTerminal: false, Tags: { team: "shop" } };
    await deploy(config);
    await deploy(config);
    expect(calls()).toEqual(["CreateAutomationRule"]);
  });

  it("repairs a condition that someone added", async () => {
    await deploy(base);
    rules[0]!.Criteria.Title = [{ Value: "x", Comparison: "EQUALS" }];
    await deploy(base);
    expect(rules[0]!.Criteria).toEqual(base.Criteria);
    expect(calls()).toEqual([
      "CreateAutomationRule",
      "BatchUpdateAutomationRules",
    ]);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    Object.assign(rules[0]!, { RuleStatus: "DISABLED", IsTerminal: true });
    fake.takeWrites();
    await deploy({ ...base, RuleName: "silent", Tags: { owner: "me" } });
    const update = fake
      .takeWrites()
      .find(([call]) => call === "BatchUpdateAutomationRules")!;
    expect(update[1].UpdateAutomationRulesRequestItems).toEqual([
      {
        ...base,
        RuleArn: RULE,
        RuleName: "silent",
        RuleStatus: "DISABLED",
        IsTerminal: true,
      },
    ]);
    expect(tags).toEqual({ owner: "me" });
  });

  it("refuses to remove a setting", async () => {
    await deploy({ ...base, RuleStatus: "DISABLED" });
    calls();
    await expect(deploy(base)).rejects.toThrow("removes RuleStatus");
    expect(calls()).toEqual([]);
  });

  it("doesn't create a second rule after a lost create", async () => {
    lost.CreateAutomationRule = [
      awsError("InternalException", "Server error", 500),
    ];
    await expect(deploy(base)).rejects.toThrow(/error|Refusing/i);
    await expect(deploy(base)).rejects.toThrow("Refusing to create a second");
    await fake.destroy();
    expect(rules).toHaveLength(1);
  });

  it("reports a call that did nothing for the rule", async () => {
    await deploy(base);
    unprocessed.BatchUpdateAutomationRules = "Bad order.";
    await expect(deploy({ ...base, RuleOrder: 2 })).rejects.toThrow(
      "couldn't update the rule",
    );
    await deploy(base);
    unprocessed.BatchGetAutomationRules = "No access.";
    await expect(deploy({ ...base, RuleOrder: 2 })).rejects.toThrow(
      /couldn't read it: No access/,
    );
    unprocessed.BatchDeleteAutomationRules = "It is busy.";
    await expect(fake.destroy()).rejects.toThrow("It is busy.");
    expect(rules).toHaveLength(1);
    await fake.destroy();
    expect(rules).toEqual([]);
  });

  it("creates a rule again that someone deleted", async () => {
    await deploy(base);
    rules = [];
    await deploy(base);
    expect(rules).toHaveLength(1);
    rules = [];
    await fake.destroy();
  });
});
