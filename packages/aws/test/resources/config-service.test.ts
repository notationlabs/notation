import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AWSConfigConfigRule,
  AWSConfigConfigurationAggregator,
  AWSConfigConfigurationRecorder,
  AWSConfigConformancePack,
  AWSConfigDeliveryChannel,
  AWSConfigRemediationConfiguration,
} from "src/resources/config-service";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const arn = (path: string) => `arn:aws:config:us-west-2:123456789012:${path}/1`;

type Live = Record<string, any> | undefined;
let recorder: Live;
let recording: boolean;
let channel: Live;
let rule: Live;
let pack: Live;
let aggregator: Live;
let remediation: Live;
/** Why AWS Config refuses the next remediation, without an error. */
let refused: string | undefined;
/** The states that the next reads of the pack return before its own. */
let packStates: string[];
/** What a change of the pack leads to. */
let packResult: string | undefined;
/** How many reads show a rule that is being deleted. */
let ruleReads: number;
let clock: number;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const live = (target: Live, code: string) => {
  if (!target) throw awsError(code);
  return target;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const saveTags = ({ Tags }: any) => {
  for (const { Key, Value } of Tags ?? []) tags[Key] = Value;
};
const NO_RECORDER = "NoSuchConfigurationRecorderException";
const NO_CHANNEL = "NoSuchDeliveryChannelException";
const NO_RULE = "NoSuchConfigRuleException";
const NO_PACK = "NoSuchConformancePackException";
const NO_AGGREGATOR = "NoSuchConfigurationAggregatorException";
const NO_REMEDIATION = "NoSuchRemediationConfigurationException";

beforeEach(() => {
  recorder = undefined;
  recording = false;
  channel = undefined;
  rule = undefined;
  pack = undefined;
  aggregator = undefined;
  remediation = undefined;
  refused = undefined;
  packStates = [];
  packResult = undefined;
  ruleReads = 2;
  clock = 0;
  tags = {};
  failures = {};
  fake = fakeDeploys(
    sdkClient("config-service", "ConfigServiceClient"),
    [
      AWSConfigConfigRule,
      AWSConfigConfigurationAggregator,
      AWSConfigConfigurationRecorder,
      AWSConfigConformancePack,
      AWSConfigDeliveryChannel,
      AWSConfigRemediationConfiguration,
    ],
    {
      PutConfigurationRecorder({ ConfigurationRecorder, Tags }) {
        recorder = {
          recordingGroup: { allSupported: true },
          recordingMode: { recordingFrequency: "CONTINUOUS" },
          ...defined(ConfigurationRecorder),
          arn: arn("configuration-recorder"),
        };
        saveTags({ Tags });
      },
      DescribeConfigurationRecorders: () => ({
        ConfigurationRecorders: [live(recorder, NO_RECORDER)],
      }),
      DescribeConfigurationRecorderStatus: () => ({
        ConfigurationRecordersStatus: [
          { name: live(recorder, NO_RECORDER).name, recording },
        ],
      }),
      StartConfigurationRecorder() {
        fail("StartConfigurationRecorder");
        live(recorder, NO_RECORDER);
        if (!channel) throw awsError("NoAvailableDeliveryChannelException");
        recording = true;
      },
      StopConfigurationRecorder() {
        live(recorder, NO_RECORDER);
        recording = false;
      },
      DeleteConfigurationRecorder() {
        live(recorder, NO_RECORDER);
        recorder = undefined;
      },
      PutDeliveryChannel({ DeliveryChannel }) {
        if (!recorder) {
          throw awsError("NoAvailableConfigurationRecorderException");
        }
        channel = defined(DeliveryChannel);
      },
      DescribeDeliveryChannels: () => ({
        DeliveryChannels: [live(channel, NO_CHANNEL)],
      }),
      DeleteDeliveryChannel() {
        live(channel, NO_CHANNEL);
        if (recording) {
          throw awsError(
            "LastDeliveryChannelDeleteFailedException",
            "The recorder runs.",
          );
        }
        channel = undefined;
      },
      PutConfigRule({ ConfigRule, Tags }) {
        if (rule?.ConfigRuleState === "DELETING") {
          throw awsError("ResourceInUseException");
        }
        rule = {
          EvaluationModes: [{ Mode: "DETECTIVE" }],
          ...defined(ConfigRule),
          ConfigRuleArn: arn("config-rule"),
          ConfigRuleId: "config-rule-1",
          ConfigRuleState: "ACTIVE",
        };
        saveTags({ Tags });
      },
      DescribeConfigRules() {
        live(rule, NO_RULE);
        if (rule!.ConfigRuleState === "DELETING" && ruleReads-- === 0) {
          rule = undefined;
        }
        const { policy, ...rest } = structuredClone(live(rule, NO_RULE));
        // This call leaves out the text of a policy.
        delete rest.Source.CustomPolicyDetails?.PolicyText;
        return { ConfigRules: [rest] };
      },
      GetCustomRulePolicy: () => ({
        PolicyText: live(rule, NO_RULE).Source.CustomPolicyDetails.PolicyText,
      }),
      DeleteConfigRule() {
        fail("DeleteConfigRule");
        if (remediation) throw awsError("ResourceInUseException", "In use");
        live(rule, NO_RULE).ConfigRuleState = "DELETING";
      },
      PutConformancePack({ Tags, TemplateBody, TemplateS3Uri, ...input }) {
        fail("PutConformancePack");
        const kind = pack ? "UPDATE" : "CREATE";
        pack = {
          ...defined(input),
          ConformancePackArn: arn("conformance-pack"),
          state: packResult ?? `${kind}_COMPLETE`,
          requested: new Date(++clock * 1000),
        };
        packStates = [`${kind}_IN_PROGRESS`, `${kind}_IN_PROGRESS`];
        packResult = undefined;
        saveTags({ Tags });
      },
      DescribeConformancePacks() {
        const { state, requested, ...rest } = live(pack, NO_PACK);
        return { ConformancePackDetails: [rest] };
      },
      DescribeConformancePackStatus() {
        const state = packStates.shift() ?? pack?.state;
        if (state === "GONE") pack = undefined;
        return {
          ConformancePackStatusDetails: pack
            ? [
                {
                  ConformancePackState: state,
                  LastUpdateRequestedTime: pack.requested,
                  ConformancePackStatusReason: state.endsWith("_FAILED")
                    ? "The template is wrong."
                    : undefined,
                },
              ]
            : [],
        };
      },
      DeleteConformancePack() {
        fail("DeleteConformancePack");
        live(pack, NO_PACK).state = packResult ?? "GONE";
        packStates = ["DELETE_IN_PROGRESS"];
        packResult = undefined;
      },
      PutConfigurationAggregator({ Tags, ...input }) {
        aggregator = {
          ...aggregator,
          ...defined(input),
          ConfigurationAggregatorArn: arn("config-aggregator"),
        };
        saveTags({ Tags });
        fail("PutConfigurationAggregator");
      },
      DescribeConfigurationAggregators: () => ({
        ConfigurationAggregators: [live(aggregator, NO_AGGREGATOR)],
      }),
      DeleteConfigurationAggregator() {
        live(aggregator, NO_AGGREGATOR);
        aggregator = undefined;
      },
      PutRemediationConfigurations({ RemediationConfigurations: [input] }) {
        fail("PutRemediationConfigurations");
        if (refused) {
          const FailureMessage = refused;
          refused = undefined;
          return {
            FailedBatches: [
              { FailureMessage, FailedRemediationConfigurations: [input] },
            ],
          };
        }
        remediation = { ...defined(input), Arn: arn("remediation") };
        return { FailedBatches: [] };
      },
      // AWS answers with an empty list if the rule has no remediation.
      DescribeRemediationConfigurations: () => ({
        RemediationConfigurations: remediation ? [remediation] : [],
      }),
      DeleteRemediationConfiguration({ ResourceType }) {
        fail("DeleteRemediationConfiguration");
        if (live(remediation, NO_REMEDIATION).ResourceType !== ResourceType) {
          throw awsError(NO_REMEDIATION);
        }
        remediation = undefined;
      },
      ListTagsForResource: () => ({
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      TagResource: saveTags,
      UntagResource({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("AWSConfigConfigurationRecorder", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigConfigurationRecorder>[1]
  >["config"];
  const base = {
    ConfigurationRecorderName: "default",
    RoleARN: "role",
  } satisfies Config;
  const full = {
    ...base,
    RecordingGroup: {
      allSupported: false,
      resourceTypes: ["AWS::S3::Bucket", "AWS::IAM::Role"],
    },
    RecordingMode: {
      recordingFrequency: "CONTINUOUS",
      recordingModeOverrides: [
        { resourceTypes: ["AWS::S3::Bucket"], recordingFrequency: "DAILY" },
      ],
    },
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigConfigurationRecorder("recorder", { config });
    });

  it("creates a recorder, and then changes nothing", async () => {
    await deploy(full);
    expect(calls()).toEqual(["PutConfigurationRecorder"]);
    recorder!.recordingGroup = {
      allSupported: false,
      includeGlobalResourceTypes: false,
      resourceTypes: ["AWS::IAM::Role", "AWS::S3::Bucket"],
      recordingStrategy: { useOnly: "INCLUSION_BY_RESOURCE_TYPES" },
    };
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    recorder!.recordingGroup = { resourceTypes: ["AWS::S3::Bucket"] };
    recorder!.recordingMode = { recordingFrequency: "DAILY" };
    await deploy({ ...base, RoleARN: "other" });
    expect(fake.takeWrites()).toEqual([
      [
        "PutConfigurationRecorder",
        {
          ConfigurationRecorder: {
            name: "default",
            roleARN: "other",
            recordingGroup: { resourceTypes: ["AWS::S3::Bucket"] },
            recordingMode: { recordingFrequency: "DAILY" },
          },
        },
      ],
    ]);
  });

  it("clears the overrides that the mode has no longer", async () => {
    await deploy(full);
    await deploy({
      ...full,
      RecordingMode: { recordingFrequency: "CONTINUOUS" },
    });
    expect(recorder!.recordingMode.recordingModeOverrides).toEqual([]);
  });

  it("refuses to remove a setting or to replace the recorder", async () => {
    await deploy(full);
    calls();
    await expect(
      deploy({ ...full, RecordingGroup: undefined }),
    ).rejects.toThrow("removes RecordingGroup");
    await expect(
      deploy({ ...full, ConfigurationRecorderName: "other" }),
    ).rejects.toThrow("Cannot replace an untested");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a recorder", async () => {
    recorder = { name: "default", roleARN: "theirs" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(recorder.roleARN).toBe("theirs");
    expect(calls()).toEqual([]);
  });

  it("changes tags, and deletes the recorder", async () => {
    await deploy(full);
    await deploy({ ...full, Tags: { owner: "me" } });
    expect(tags).toEqual({ owner: "me" });
    await fake.destroy();
    expect(recorder).toBeUndefined();
  });
});

describe("AWSConfigDeliveryChannel", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigDeliveryChannel>[1]
  >["config"];
  const base = {
    DeliveryChannelName: "default",
    ConfigurationRecorderName: "default",
    S3BucketName: "history",
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigDeliveryChannel("channel", { config });
    });

  beforeEach(() => {
    recorder = { name: "default" };
  });

  it("starts the recorder, and starts it again if someone stops it", async () => {
    await deploy(base);
    expect(calls()).toEqual([
      "PutDeliveryChannel",
      "StartConfigurationRecorder",
    ]);
    expect(recording).toBe(true);
    await deploy(base);
    expect(calls()).toEqual([]);
    recording = false;
    await deploy(base);
    expect(calls()).toEqual(["StartConfigurationRecorder"]);
    await deploy({ ...base, Recording: false });
    expect(calls()).toEqual(["StopConfigurationRecorder"]);
  });

  it("starts the recorder that the same deploy creates, and deletes in reverse", async () => {
    recorder = undefined;
    await fake.deploy(() => {
      const made = new AWSConfigConfigurationRecorder("recorder", {
        config: { ConfigurationRecorderName: "default", RoleARN: "role" },
      });
      new AWSConfigDeliveryChannel("channel", {
        config: {
          ...base,
          ConfigurationRecorderName: made.outputRef(
            "ConfigurationRecorderName",
          ),
        },
      });
    });
    expect(recording).toBe(true);
    calls();
    await fake.destroy();
    expect(calls()).toEqual([
      "StopConfigurationRecorder",
      "DeleteDeliveryChannel",
      "DeleteConfigurationRecorder",
    ]);
  });

  it("keeps the channel when the start fails, and starts it later", async () => {
    failures.StartConfigurationRecorder = [
      awsError("AccessDeniedException", "Not allowed"),
    ];
    await expect(deploy(base)).rejects.toThrow(/AWS created the .*Not allowed/);
    calls();
    await deploy(base);
    expect(calls()).toEqual(["StartConfigurationRecorder"]);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    Object.assign(channel!, { s3KeyPrefix: "theirs", snsTopicARN: "topic" });
    await deploy({ ...base, S3BucketName: "other" });
    expect(fake.takeWrites()).toEqual([
      [
        "PutDeliveryChannel",
        {
          DeliveryChannel: {
            name: "default",
            s3BucketName: "other",
            s3KeyPrefix: "theirs",
            snsTopicARN: "topic",
          },
        },
      ],
    ]);
  });

  it("refuses to remove a setting", async () => {
    await deploy({ ...base, SnsTopicARN: "topic" });
    calls();
    await expect(deploy(base)).rejects.toThrow("removes SnsTopicARN");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a channel", async () => {
    channel = { name: "default", s3BucketName: "theirs" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(channel).toBeDefined();
    expect(calls()).toEqual([]);
  });

  it("deletes the channel of a recorder that is gone", async () => {
    await deploy(base);
    recorder = undefined;
    recording = false;
    await fake.destroy();
    expect(channel).toBeUndefined();
  });
});

describe("AWSConfigConfigRule", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigConfigRule>[1]
  >["config"];
  const base = {
    ConfigRuleName: "encrypted",
    Source: { Owner: "AWS", SourceIdentifier: "S3_DEFAULT_ENCRYPTION_KMS" },
  } satisfies Config;
  const full = {
    ...base,
    Description: "Checks buckets",
    Scope: { ComplianceResourceTypes: ["AWS::S3::Bucket"] },
    InputParameters: '{"a": "1", "b": "2"}',
    Tags: { team: "shop" },
  } satisfies Config;
  const policy = (PolicyText: string): Config => ({
    ConfigRuleName: "guard",
    Source: {
      Owner: "CUSTOM_POLICY",
      SourceDetails: [
        {
          EventSource: "aws.config",
          MessageType: "ConfigurationItemChangeNotification",
        },
      ],
      CustomPolicyDetails: { PolicyRuntime: "guard-2.x.x", PolicyText },
    },
  });
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigConfigRule("rule", { config });
    });

  it("creates a rule, and then changes nothing", async () => {
    await deploy(full);
    expect(calls()).toEqual(["PutConfigRule"]);
    rule!.InputParameters = '{"b":"2","a":"1"}';
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("repairs a policy that someone changed", async () => {
    await deploy(policy("rule one {}"));
    await deploy(policy("rule one {}"));
    expect(calls()).toEqual(["PutConfigRule"]);
    rule!.Source.CustomPolicyDetails.PolicyText = "rule two {}";
    await deploy(policy("rule one {}"));
    expect(calls()).toEqual(["PutConfigRule"]);
    expect(rule!.Source.CustomPolicyDetails.PolicyText).toBe("rule one {}");
  });

  it("repairs a scope that someone narrowed", async () => {
    await deploy(full);
    rule!.Scope.TagKey = "ignored";
    await deploy(full);
    expect(rule!.Scope).toEqual(full.Scope);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    Object.assign(rule!, {
      Description: "Theirs",
      EvaluationModes: [{ Mode: "PROACTIVE" }],
    });
    await deploy({ ...base, MaximumExecutionFrequency: "One_Hour" });
    const [[, input]] = fake.takeWrites() as any;
    expect(input.ConfigRule).toMatchObject({
      Description: "Theirs",
      EvaluationModes: [{ Mode: "PROACTIVE" }],
      MaximumExecutionFrequency: "One_Hour",
    });
  });

  it("refuses to remove a setting, and input that isn't JSON", async () => {
    await deploy(full);
    calls();
    await expect(
      deploy({ ...full, InputParameters: undefined }),
    ).rejects.toThrow("removes InputParameters");
    await expect(deploy({ ...full, InputParameters: "a=1" })).rejects.toThrow(
      "Expected a JSON object",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a rule, also if it is being deleted", async () => {
    rule = { Source: {}, ConfigRuleState: "ACTIVE" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    rule.ConfigRuleState = "DELETING";
    await expect(deploy(base)).rejects.toThrow("still deleting");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("waits until the rule is gone", async () => {
    await deploy(base);
    calls();
    await fake.destroy();
    expect(rule).toBeUndefined();
    expect(calls()).toEqual(["DeleteConfigRule"]);
  });

  it("explains why AWS refuses a delete", async () => {
    await deploy(base);
    failures.DeleteConfigRule = [
      awsError("ResourceInUseException", "It is in use."),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      /It is in use\. Delete its remediation configuration/,
    );
    expect(rule).toBeDefined();
  });
});

describe("AWSConfigConformancePack", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigConformancePack>[1]
  >["config"];
  const base = {
    ConformancePackName: "s3",
    TemplateBody: "Resources: {}",
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigConformancePack("pack", { config });
    });

  it("waits for a pack, and then changes nothing", async () => {
    const config: Config = {
      ...base,
      ConformancePackInputParameters: [
        { ParameterName: "a", ParameterValue: "1" },
        { ParameterName: "b", ParameterValue: "2" },
      ],
    };
    await deploy(config);
    expect(packStates).toEqual([]);
    pack!.ConformancePackInputParameters.reverse();
    await deploy(config);
    expect(calls()).toEqual(["PutConformancePack"]);
  });

  it("reports a pack that failed, keeps it, and deploys it again", async () => {
    packResult = "CREATE_FAILED";
    await expect(deploy(base)).rejects.toThrow(
      /CREATE_FAILED .*The template is wrong\./,
    );
    calls();
    await deploy(base);
    expect(calls()).toEqual(["PutConformancePack"]);
    expect(pack!.state).toBe("UPDATE_COMPLETE");
    await deploy(base);
    expect(calls()).toEqual([]);
  });

  it("waits for an update, and reports one that failed", async () => {
    await deploy(base);
    calls();
    const config = { ...base, TemplateBody: "Resources: { A: {} }" };
    packResult = "UPDATE_FAILED";
    await expect(deploy(config)).rejects.toThrow("UPDATE_FAILED");
    await deploy(config);
    expect(pack!.state).toBe("UPDATE_COMPLETE");
    expect(calls()).toEqual(["PutConformancePack", "PutConformancePack"]);
  });

  it("waits while AWS Config works on an earlier change", async () => {
    await deploy(base);
    failures.PutConformancePack = [awsError("ResourceInUseException", "Busy")];
    await deploy({ ...base, TemplateBody: "Resources: { A: {} }" });
    failures.DeleteConformancePack = [
      awsError("ResourceInUseException", "Busy"),
    ];
    await fake.destroy();
    expect(pack).toBeUndefined();
  });

  it("sends back what the config doesn't set, and can change the source", async () => {
    await deploy(base);
    fake.takeWrites();
    pack!.Scope = { TagKey: "theirs" };
    const { TemplateBody: _, ...rest } = base;
    await deploy({ ...rest, TemplateS3Uri: "s3://packs/s3.yaml" });
    const [[, input]] = fake.takeWrites() as any;
    expect(defined(input)).toEqual({
      ConformancePackName: "s3",
      TemplateS3Uri: "s3://packs/s3.yaml",
      Scope: { TagKey: "theirs" },
    });
  });

  it("doesn't change which managed pack it is", async () => {
    const managed = (SourceIdentifier: string): Config => ({
      ConformancePackName: "s3",
      Source: { SourceIdentifier },
    });
    await deploy(managed("one"));
    calls();
    for (const other of [managed("two"), base]) {
      await expect(deploy(other)).rejects.toThrow("can change the Source");
    }
    // Someone replaced it with a pack from a template.
    delete pack!.Source;
    pack!.Type = "CUSTOM";
    await expect(deploy(managed("one"))).rejects.toThrow(
      "can change the Source",
    );
    expect(calls()).toEqual([]);
  });

  it("deploys a managed pack that failed again", async () => {
    packResult = "CREATE_FAILED";
    const config: Config = {
      ConformancePackName: "s3",
      Source: { SourceIdentifier: "one" },
    };
    await expect(deploy(config)).rejects.toThrow("CREATE_FAILED");
    await deploy(config);
    expect(pack!.state).toBe("UPDATE_COMPLETE");
  });

  it("needs one source", async () => {
    await expect(deploy({ ConformancePackName: "s3" })).rejects.toThrow(
      "exactly one of TemplateBody",
    );
    await expect(
      deploy({ ...base, TemplateS3Uri: "s3://packs/s3.yaml" }),
    ).rejects.toThrow("has TemplateBody and TemplateS3Uri");
    expect(calls()).toEqual([]);
  });

  it("refuses to remove a setting", async () => {
    await deploy({ ...base, Scope: { TagKey: "team" } });
    calls();
    await expect(deploy(base)).rejects.toThrow("removes Scope");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a pack, also if it is being deleted", async () => {
    pack = { ConformancePackArn: "theirs", state: "CREATE_COMPLETE" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    pack.state = "DELETE_IN_PROGRESS";
    await expect(deploy(base)).rejects.toThrow("still deleting");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("reports a delete that failed, and tries it again", async () => {
    await deploy(base);
    packResult = "DELETE_FAILED";
    await expect(fake.destroy()).rejects.toThrow("DELETE_FAILED");
    await fake.destroy();
    expect(pack).toBeUndefined();
  });
});

describe("AWSConfigConfigurationAggregator", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigConfigurationAggregator>[1]
  >["config"];
  const base = {
    ConfigurationAggregatorName: "all",
    AccountAggregationSources: [
      {
        AccountIds: ["123456789012", "210987654321"],
        AwsRegions: ["us-west-2", "eu-west-1"],
      },
    ],
  } satisfies Config;
  const full = {
    ...base,
    AggregatorFilters: {
      ResourceType: { Type: "INCLUDE", Value: ["AWS::S3::Bucket"] },
    },
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigConfigurationAggregator("all", { config });
    });

  it("creates an aggregator, and then changes nothing", async () => {
    await deploy(full);
    aggregator!.AccountAggregationSources = [
      {
        AccountIds: ["210987654321", "123456789012"],
        AwsRegions: ["eu-west-1", "us-west-2"],
        AllAwsRegions: false,
      },
    ];
    await deploy(full);
    expect(calls()).toEqual(["PutConfigurationAggregator"]);
  });

  it("repairs a filter that someone added to", async () => {
    await deploy(full);
    aggregator!.AggregatorFilters.ServicePrincipal = {
      Type: "INCLUDE",
      Value: ["theirs"],
    };
    await deploy(full);
    expect(aggregator!.AggregatorFilters).toEqual(full.AggregatorFilters);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    aggregator!.AggregatorFilters = full.AggregatorFilters;
    const sources = [{ AccountIds: ["123456789012"], AllAwsRegions: true }];
    await deploy({ ...base, AccountAggregationSources: sources });
    expect(fake.takeWrites()).toEqual([
      [
        "PutConfigurationAggregator",
        {
          ConfigurationAggregatorName: "all",
          AccountAggregationSources: sources,
          AggregatorFilters: full.AggregatorFilters,
        },
      ],
    ]);
  });

  it("refuses to remove a setting or to replace the aggregator", async () => {
    await deploy(full);
    calls();
    await expect(
      deploy({ ...full, AggregatorFilters: undefined }),
    ).rejects.toThrow("removes AggregatorFilters");
    await expect(
      deploy({ ...full, ConfigurationAggregatorName: "other" }),
    ).rejects.toThrow("Cannot replace an untested");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over an aggregator, also not one of a lost create", async () => {
    failures.PutConfigurationAggregator = [
      awsError("InternalError", "Server error", 500),
    ];
    await expect(deploy(base)).rejects.toThrow();
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await expect(fake.destroy()).rejects.toThrow("Cannot confirm that deploy");
    expect(aggregator).toBeDefined();
  });

  it("changes tags, and deletes the aggregator", async () => {
    await deploy(full);
    calls();
    await deploy({ ...full, Tags: { owner: "me" } });
    expect(tags).toEqual({ owner: "me" });
    expect(calls()).not.toContain("PutConfigurationAggregator");
    await fake.destroy();
    expect(aggregator).toBeUndefined();
  });
});

describe("AWSConfigRemediationConfiguration", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigRemediationConfiguration>[1]
  >["config"];
  const base = {
    ConfigRuleName: "encrypted",
    TargetType: "SSM_DOCUMENT",
    TargetId: "AWS-EnableS3BucketEncryption",
  } satisfies Config;
  const full = {
    ...base,
    ResourceType: "AWS::S3::Bucket",
    Parameters: {
      BucketName: { ResourceValue: { Value: "RESOURCE_ID" } },
      SSEAlgorithm: { StaticValue: { Values: ["AES256"] } },
    },
    Automatic: true,
    MaximumAutomaticAttempts: 3,
    RetryAttemptSeconds: 60,
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigRemediationConfiguration("encrypt", { config });
    });

  it("creates a remediation, and then changes nothing", async () => {
    await deploy(full);
    await deploy(full);
    expect(fake.takeWrites()).toEqual([
      ["PutRemediationConfigurations", { RemediationConfigurations: [full] }],
    ]);
  });

  it("repairs a parameter that someone changed or added", async () => {
    await deploy(full);
    remediation!.Parameters.SSEAlgorithm.StaticValue.Values = ["aws:kms"];
    await deploy(full);
    expect(remediation!.Parameters).toEqual(full.Parameters);
    remediation!.Parameters.Theirs = { StaticValue: { Values: ["x"] } };
    await deploy(full);
    expect(remediation!.Parameters).toEqual(full.Parameters);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    const { ConfigRuleName: _, ...theirs } = full;
    Object.assign(remediation!, theirs);
    await deploy({ ...base, TargetId: "other" });
    expect(fake.takeWrites()).toEqual([
      [
        "PutRemediationConfigurations",
        { RemediationConfigurations: [{ ...full, TargetId: "other" }] },
      ],
    ]);
  });

  it("sends back the limits that the config doesn't set, and removes its own", async () => {
    const limits = (SsmControls: object) => ({
      ...base,
      ExecutionControls: { SsmControls },
    });
    await deploy(limits({ ErrorPercentage: 10 }));
    remediation!.ExecutionControls.SsmControls.ConcurrentExecutionRatePercentage = 5;
    await deploy({ ...limits({ ErrorPercentage: 10 }), TargetId: "other" });
    expect(remediation!.ExecutionControls.SsmControls).toEqual({
      ErrorPercentage: 10,
      ConcurrentExecutionRatePercentage: 5,
    });
    await deploy(limits({ ConcurrentExecutionRatePercentage: 7 }));
    expect(remediation!.ExecutionControls.SsmControls).toEqual({
      ConcurrentExecutionRatePercentage: 7,
    });
  });

  it("doesn't show a value that it sends back in an error", async () => {
    await deploy(base);
    remediation!.Parameters = {
      Token: { StaticValue: { Values: ["their-long-value"] } },
    };
    failures.PutRemediationConfigurations = [
      awsError(
        "InvalidParameterValueException",
        "Bad value their-long-value for Token",
      ),
    ];
    const error = await deploy({ ...base, TargetId: "other" }).then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toMatch(/Bad value/);
    expect(error?.message).not.toContain("their-long-value");
    expect(JSON.stringify(fake.events)).not.toContain("their-long-value");
  });

  it("reports a remediation that AWS refuses without an error", async () => {
    refused = "The document doesn't exist.";
    await expect(deploy(full)).rejects.toThrow("The document doesn't exist.");
    expect(remediation).toBeUndefined();
    await deploy(full);
    refused = "The document doesn't exist.";
    await expect(deploy({ ...full, TargetId: "other" })).rejects.toThrow(
      /couldn't update .*The document doesn't exist/,
    );
    await deploy({ ...full, TargetId: "other" });
    expect(remediation!.TargetId).toBe("other");
  });

  it("refuses to remove a setting or to change the type", async () => {
    await deploy(full);
    calls();
    await expect(deploy({ ...full, Automatic: undefined })).rejects.toThrow(
      "removes Automatic",
    );
    await expect(
      deploy({ ...full, ResourceType: "AWS::IAM::Role" }),
    ).rejects.toThrow("can change ResourceType");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a remediation", async () => {
    remediation = { ...base, TargetId: "theirs" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(remediation.TargetId).toBe("theirs");
  });

  it("is deleted before its rule, and after a running repair", async () => {
    await fake.deploy(() => {
      const rule = new AWSConfigConfigRule("rule", {
        config: {
          ConfigRuleName: "encrypted",
          Source: {
            Owner: "AWS",
            SourceIdentifier: "S3_DEFAULT_ENCRYPTION_KMS",
          },
        },
      });
      new AWSConfigRemediationConfiguration("encrypt", {
        config: { ...full, ConfigRuleName: rule.outputRef("ConfigRuleName") },
      });
    });
    failures.DeleteRemediationConfiguration = [
      awsError("RemediationInProgressException", "It runs."),
    ];
    calls();
    await fake.destroy();
    expect(remediation).toBeUndefined();
    expect(calls()).toEqual([
      "DeleteRemediationConfiguration",
      "DeleteRemediationConfiguration",
      "DeleteConfigRule",
    ]);
  });
});
