// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
} from "@notation/resource";
import type { DescribeConfigRulesOutput } from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  readOrMissing,
  removedParam,
} from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import {
  beingDeleted,
  keptSetting,
  readOnly,
  readTags,
  setTags,
  takeoverRefusal,
} from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () => import("@notation/blueprints-aws-config-service/config-rule"),
  )
).values;

const NAME = "AWSConfigConfigRule";

const scopeValue = v.strictObject({
  /**
   * The types of the resources, such as `AWS::S3::Bucket`.
   *
   * Constraint: 0 to 100 entries
   */
  ComplianceResourceTypes: v.optional(
    v.pipe(v.array(v.string()), v.maxLength(100)),
  ),
  /** The tag that the resources have. */
  TagKey: v.optional(v.string()),
  TagValue: v.optional(v.string()),
  /** The ID of the only resource. Needs one type in `ComplianceResourceTypes`. */
  ComplianceResourceId: v.optional(v.string()),
  ServicePrincipals: v.optional(v.pipe(v.array(v.string()), v.maxLength(100))),
});

const sourceValue = v.strictObject({
  /** `AWS` for a managed rule, `CUSTOM_LAMBDA` for a function, or `CUSTOM_POLICY` for a Guard policy. */
  Owner: v.picklist(values["Source.Owner"]),
  /** The identifier of the managed rule, or the ARN of the function. */
  SourceIdentifier: v.optional(v.string()),
  /** What makes a custom rule run. */
  SourceDetails: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          EventSource: v.picklist(values["Source.SourceDetails[].EventSource"]),
          MessageType: v.picklist(values["Source.SourceDetails[].MessageType"]),
          MaximumExecutionFrequency: v.optional(
            v.picklist(
              values["Source.SourceDetails[].MaximumExecutionFrequency"],
            ),
          ),
        }),
      ),
      v.maxLength(25),
    ),
  ),
  CustomPolicyDetails: v.optional(
    v.strictObject({
      /** Such as `guard-2.x.x`. */
      PolicyRuntime: v.string(),
      /**
       * The Guard policy. It must not contain secrets.
       *
       * Constraint: 0 to 10000 characters
       */
      PolicyText: v.pipe(v.string(), v.maxLength(10_000)),
      EnableDebugLogDelivery: v.optional(v.boolean()),
    }),
  ),
});

type Source = v.InferOutput<typeof sourceValue>;

export type AWSConfigConfigRuleKey = {
  ConfigRuleName: string;
};

export type AWSConfigConfigRuleUpdateParams = {
  Description?: string;
  Scope?: v.InferOutput<typeof scopeValue>;
  Source: Source;
  InputParameters?: string;
  MaximumExecutionFrequency?: (typeof values)["MaximumExecutionFrequency"][number];
  EvaluationModes?: {
    Mode: (typeof values)["EvaluationModes[].Mode"][number];
  }[];
  Tags?: Tags;
};

export type AWSConfigConfigRuleCreateParams = AWSConfigConfigRuleKey &
  AWSConfigConfigRuleUpdateParams;

export type AWSConfigConfigRuleReadResult = {
  ConfigRuleArn?: string;
  ConfigRuleId?: string;
};

export type AWSConfigConfigRuleSchema = {
  Key: AWSConfigConfigRuleKey;
  CreateParams: AWSConfigConfigRuleCreateParams;
  UpdateParams: AWSConfigConfigRuleUpdateParams;
  ReadResult: AWSConfigConfigRuleReadResult;
};

const awsConfigConfigRule = resource<AWSConfigConfigRuleSchema>({
  type: "aws/config-service/AWSConfigConfigRule",
  provider: "@notation/aws/resources/config-service",
  deletes: "evaluation results",
  requireCreateResult: true,
  untested: true,
});

const awsConfigConfigRuleItems = {
  /**
   * The name of the rule.
   *
   * Constraint: 1 to 128 characters, matching \S
   */
  ConfigRuleName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.regex(/\S/), v.maxLength(128)),
  },
  /**
   * What the rule is for.
   *
   * Constraint: 0 to 256 characters
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(256)),
  },
  /** The resources whose changes make the rule run. Without it, a change of any recorded resource does. */
  Scope: {
    propertyType: "param",
    presence: "optional",
    value: scopeValue,
  },
  /** What evaluates the resources. */
  Source: {
    propertyType: "param",
    presence: "required",
    value: sourceValue,
  },
  /**
   * The parameters of the rule, as a JSON object. They must not contain secrets.
   *
   * Constraint: 1 to 1024 characters
   */
  InputParameters: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(1024),
      v.check(
        (text) => parsed(text) !== undefined,
        "Expected a JSON object, such as the result of JSON.stringify",
      ),
    ),
  },
  /** How often a periodic rule runs. AWS runs it every 24 hours unless you set it. */
  MaximumExecutionFrequency: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.MaximumExecutionFrequency),
  },
  /** Whether the rule checks resources that exist, ones before their creation, or both. AWS only does the first unless you set it. */
  EvaluationModes: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.strictObject({ Mode: v.picklist(values["EvaluationModes[].Mode"]) }),
      ),
      v.minLength(1),
    ),
  },
  /**
   * The tags of the rule.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the rule. */
  ConfigRuleArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The ID of the rule. */
  ConfigRuleId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "Description",
  "Scope",
  "InputParameters",
  "MaximumExecutionFrequency",
  "EvaluationModes",
] as const;

type Params = AWSConfigConfigRuleUpdateParams;
type Rule = NonNullable<DescribeConfigRulesOutput["ConfigRules"]>[number];

/**
 * Untested. Replacement is disabled. Checks the resources that AWS Config
 * records. Deploy reads the rule before it creates it, and refuses one that
 * exists. If someone else creates it between the read and the create, deploy
 * overwrites it.
 *
 * Follows the blueprint `aws/config-service/config-rule` at version 1.0.0.
 */
export const AWSConfigConfigRule = refuseCredentials(
  awsConfigConfigRule.defineSchema(awsConfigConfigRuleItems).defineOperations({
    create: async (params) => {
      const name = params.ConfigRuleName;
      const existing = await orMissing(describeRule(name));
      if (existing?.ConfigRuleState === "DELETING") {
        throw beingDeleted("rule", name);
      }
      if (existing) throw takeoverRefusal(NAME, name);
      try {
        await awsConfigClient().putConfigRule({
          ConfigRule: ruleRequest(name, params),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key, context, params) => {
      const rule = await describeRule(key.ConfigRuleName);
      checkState(
        `the rule ${key.ConfigRuleName}`,
        rule.ConfigRuleState,
        { changing: ["DELETING"], failed: [] },
        context,
      );
      const live = await liveSettings(rule);
      return {
        ...key,
        ...observedSettings<Params>(["Source", ...KEPT], live, params),
        ...(params?.Scope && {
          Scope: inConfigForm(params.Scope, live.Scope) as Params["Scope"],
        }),
        ...(params?.InputParameters !== undefined && {
          InputParameters: sameJson(
            live.InputParameters,
            params.InputParameters,
          )
            ? params.InputParameters
            : live.InputParameters,
        }),
        Tags: await readTags(NAME, rule.ConfigRuleArn),
        ConfigRuleArn: rule.ConfigRuleArn,
        ConfigRuleId: rule.ConfigRuleId,
      };
    },

    update: async ({ ConfigRuleName: name }, patch, params) => {
      const rule = await describeRule(name);
      if (Object.keys(patch).some((param) => param !== "Tags")) {
        const removed = KEPT.find(
          (param) => param in patch && params[param] === undefined,
        );
        if (removed) throw new Error(keptSetting("rule", removed));
        // AWS doesn't say what an update does to a setting that it leaves out.
        const live = await liveSettings(rule);
        const sent: Params = { Source: params.Source };
        for (const param of KEPT) {
          Object.assign(sent, { [param]: params[param] ?? live[param] });
        }
        await change(() =>
          awsConfigClient().putConfigRule({
            ConfigRule: {
              ...ruleRequest(name, sent),
              // The config doesn't have it, so this keeps what the rule has.
              RuleEvaluationVisibility: rule.RuleEvaluationVisibility,
            },
          }),
        );
      }
      if ("Tags" in patch) {
        await setTags(NAME, rule.ConfigRuleArn, params.Tags ?? {});
      }
    },

    delete: async ({ ConfigRuleName }, _state, context) =>
      keepContext(context, async () => {
        const rule = await orMissing(describeRule(ConfigRuleName));
        if (!rule) return;
        if (!context?.deleting && rule.ConfigRuleState !== "DELETING") {
          await deleteRule(ConfigRuleName);
        }
        throw waiting(
          `AWS Config to delete the rule ${ConfigRuleName}`,
          context,
          { deleting: true },
        );
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its evaluation results.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("rule", removed);
    },
  }),
  {
    reason:
      "AWS Config returns the parameters and the policy of a rule as plain text, and Notation would store the secret in its state. Let the function of the rule read the secret from Secrets Manager instead.",
  },
);

export type AWSConfigConfigRuleInstance = InstanceType<
  typeof AWSConfigConfigRule
>;

function parsed(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** The order of the members and white space mean nothing to a rule. */
function sameJson(live: string | undefined, wanted: string): boolean {
  const actual = parsed(live || "{}");
  const config = parsed(wanted);
  return (
    actual !== undefined &&
    config !== undefined &&
    JSON.stringify(Object.entries(actual).sort(byName)) ===
      JSON.stringify(Object.entries(config).sort(byName))
  );
}

const byName = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a < b ? -1 : 1;

const ruleRequest = (ConfigRuleName: string, params: Params) => ({
  ConfigRuleName,
  Description: params.Description,
  Scope: params.Scope,
  Source: params.Source,
  InputParameters: params.InputParameters,
  MaximumExecutionFrequency: params.MaximumExecutionFrequency,
  EvaluationModes: params.EvaluationModes,
});

const describeRule = (name: string): Promise<Rule> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeConfigRules({
      ConfigRuleNames: [name],
    });
    return output.ConfigRules;
  });

/** Only another call returns the text of a Guard policy. */
async function liveSettings(rule: Rule): Promise<Params> {
  const details = rule.Source?.CustomPolicyDetails;
  const settings = {
    Description: rule.Description,
    Scope: rule.Scope,
    Source: rule.Source,
    InputParameters: rule.InputParameters,
    MaximumExecutionFrequency: rule.MaximumExecutionFrequency,
    EvaluationModes: rule.EvaluationModes,
  } as Params;
  if (rule.Source?.Owner !== "CUSTOM_POLICY") return settings;
  const { PolicyText } = await readOrMissing(NAME, () =>
    awsConfigClient().getCustomRulePolicy({
      ConfigRuleName: rule.ConfigRuleName,
    }),
  );
  return {
    ...settings,
    Source: {
      ...settings.Source,
      CustomPolicyDetails: {
        ...details,
        PolicyText,
      } as Source["CustomPolicyDetails"],
    },
  };
}

async function deleteRule(ConfigRuleName: string): Promise<void> {
  const client = awsConfigClient();
  try {
    await client.deleteConfigRule({ ConfigRuleName });
  } catch (error) {
    const known = matchError(error, client.deleteConfigRule);
    if (known?.kind === "not found") return;
    if (known?.kind !== "refused") throw mapToStandardError(error, { known });
    throw new ResourceDeletionRefusedError(
      `AWS Config refused to delete the rule ${ConfigRuleName}: ${(error as Error).message} Delete its remediation configuration first, then try again.`,
      { cause: error },
    );
  }
}
