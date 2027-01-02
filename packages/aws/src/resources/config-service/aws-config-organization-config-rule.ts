// Checking level: untested
import type {
  DescribeOrganizationConfigRulesOutput,
  PutOrganizationConfigRuleInput,
} from "@notation/blueprints-aws-config-service";
import { isUnknownAfterApply, resource } from "@notation/resource";
import * as v from "valibot";
import { awsConfigClient } from "src/resources/config-service/client";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import { isSet } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { findInPages, organizationDeployments, sentBack } from "./organization";
import { keptSetting, parsedJson, readTags, sameJson, setTags } from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () =>
      import("@notation/blueprints-aws-config-service/organization-config-rule"),
  )
).values;

const NAME = "AWSConfigOrganizationConfigRule";

const text = (maxLength: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(maxLength));

const accounts = v.pipe(
  v.array(v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected an account ID"))),
  v.maxLength(1000),
);

/** The members that the three kinds of rules have in common. */
const common = {
  /** Constraint: 0 to 256 characters */
  Description: v.optional(v.pipe(v.string(), v.maxLength(256))),
  /**
   * The parameters of the rule, as a JSON object. They must not contain secrets.
   *
   * Constraint: 1 to 1024 characters
   */
  InputParameters: v.optional(
    v.pipe(
      text(1024),
      v.check(
        (json) => parsedJson(json) !== undefined,
        "Expected a JSON object, such as the result of JSON.stringify",
      ),
    ),
  ),
  /** How often a periodic rule runs. */
  MaximumExecutionFrequency: v.optional(
    v.picklist(
      values["OrganizationManagedRuleMetadata.MaximumExecutionFrequency"],
    ),
  ),
  /** The types of the resources, such as `AWS::S3::Bucket`. */
  ResourceTypesScope: v.optional(v.pipe(v.array(text(256)), v.maxLength(100))),
  /** The ID of the only resource. */
  ResourceIdScope: v.optional(text(768)),
  /** The tag that the resources have. */
  TagKeyScope: v.optional(text(128)),
  TagValueScope: v.optional(text(256)),
};

const managedValue = v.strictObject({
  ...common,
  /** The identifier of the managed rule, such as `S3_BUCKET_VERSIONING_ENABLED`. */
  RuleIdentifier: text(256),
});

const customValue = v.strictObject({
  ...common,
  /** The ARN of the function, which is in the account that deploys the rule. */
  LambdaFunctionArn: text(256),
  /** What makes the rule run. */
  OrganizationConfigRuleTriggerTypes: v.pipe(
    v.array(
      v.picklist(
        values[
          "OrganizationCustomRuleMetadata.OrganizationConfigRuleTriggerTypes"
        ],
      ),
    ),
    v.minLength(1),
  ),
});

const policyValue = v.strictObject({
  ...common,
  /** What makes the rule run. */
  OrganizationConfigRuleTriggerTypes: v.optional(
    v.pipe(
      v.array(
        v.picklist(
          values[
            "OrganizationCustomPolicyRuleMetadata.OrganizationConfigRuleTriggerTypes"
          ],
        ),
      ),
      v.minLength(1),
    ),
  ),
  /** Always `guard-2.x.x`. */
  PolicyRuntime: v.pipe(v.string(), v.regex(/^guard-2\.x\.x$/)),
  /**
   * The Guard policy. It must not contain secrets.
   *
   * Constraint: 0 to 10000 characters
   */
  PolicyText: v.pipe(v.string(), v.maxLength(10_000)),
  /** The accounts that log how they evaluate the policy. */
  DebugLogDeliveryAccounts: v.optional(accounts),
});

type Settings = {
  OrganizationManagedRuleMetadata?: v.InferOutput<typeof managedValue>;
  OrganizationCustomRuleMetadata?: v.InferOutput<typeof customValue>;
  OrganizationCustomPolicyRuleMetadata?: v.InferOutput<typeof policyValue>;
  ExcludedAccounts?: string[];
};

export type AWSConfigOrganizationConfigRuleKey = {
  OrganizationConfigRuleName: string;
};

export type AWSConfigOrganizationConfigRuleUpdateParams = Settings & {
  Tags?: Tags;
};

export type AWSConfigOrganizationConfigRuleCreateParams =
  AWSConfigOrganizationConfigRuleKey &
    AWSConfigOrganizationConfigRuleUpdateParams;

export type AWSConfigOrganizationConfigRuleSchema = {
  Key: AWSConfigOrganizationConfigRuleKey;
  CreateParams: AWSConfigOrganizationConfigRuleCreateParams;
  UpdateParams: AWSConfigOrganizationConfigRuleUpdateParams;
  ReadResult: { OrganizationConfigRuleArn?: string };
};

const awsConfigOrganizationConfigRule =
  resource<AWSConfigOrganizationConfigRuleSchema>({
    type: "aws/config-service/AWSConfigOrganizationConfigRule",
    provider: "@notation/aws/resources/config-service",
    deletes: "evaluation results in all accounts",
    requireCreateResult: true,
    untested: true,
  });

const optional = { propertyType: "param", presence: "optional" } as const;

const awsConfigOrganizationConfigRuleItems = {
  /**
   * The name of the rule.
   *
   * Constraint: 1 to 64 letters, digits, hyphens and underscores
   */
  OrganizationConfigRuleName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9_-]{1,64}$/,
        "Expected 1 to 64 letters, digits, hyphens and underscores",
      ),
    ),
  },
  /** A rule that AWS has written. */
  OrganizationManagedRuleMetadata: { ...optional, value: managedValue },
  /** A rule that a Lambda function evaluates. */
  OrganizationCustomRuleMetadata: { ...optional, value: customValue },
  /** A rule that is written in Guard. */
  OrganizationCustomPolicyRuleMetadata: { ...optional, value: policyValue },
  /**
   * The accounts of the organization that don't get the rule.
   *
   * Constraint: 0 to 1000 entries
   */
  ExcludedAccounts: { ...optional, value: accounts },
  /**
   * The tags of the rule.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the rule. */
  OrganizationConfigRuleArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** What evaluates the resources. A rule has one of them. */
const KINDS = [
  "OrganizationManagedRuleMetadata",
  "OrganizationCustomRuleMetadata",
  "OrganizationCustomPolicyRuleMetadata",
] as const;

const SETTINGS = [...KINDS, "ExcludedAccounts"] as const;

const OTHER_KIND =
  "AWS doesn't document whether an update can turn an organization rule into another kind of rule. Declare a rule with another resource ID and name for that.";

type Rule = NonNullable<
  DescribeOrganizationConfigRulesOutput["OrganizationConfigRules"]
>[number];

const deployments = organizationDeployments({
  type: NAME,
  what: "organization rule",
  exists: async (name) => (await orMissing(describeRule(name))) !== undefined,
  readStatus: async (name) => {
    const status = await orMissing(
      findInPages(
        NAME,
        async (NextToken) => {
          const output =
            await awsConfigClient().describeOrganizationConfigRuleStatuses({
              OrganizationConfigRuleNames: [name],
              NextToken,
            });
          return {
            entries: output.OrganizationConfigRuleStatuses,
            next: output.NextToken,
          };
        },
        (entry) => entry.OrganizationConfigRuleName === name,
      ),
    );
    return (
      status && {
        state: status.OrganizationRuleStatus,
        errorCode: status.ErrorCode,
        errorMessage: status.ErrorMessage,
        changedAt: status.LastUpdateTime,
      }
    );
  },
  failedAccounts: async (OrganizationConfigRuleName, state) => {
    const output =
      await awsConfigClient().getOrganizationConfigRuleDetailedStatus({
        OrganizationConfigRuleName,
        Filters: { MemberAccountRuleStatus: state as "CREATE_FAILED" },
      });
    return output.OrganizationConfigRuleDetailedStatus ?? [];
  },
});

/**
 * Untested. Replacement is disabled. A rule that AWS Config deploys to the
 * accounts of an organization. Only its management account or a delegated
 * administrator can deploy it. Deploy reads the rule before it creates it, and
 * refuses one that exists. If someone else creates it between the read and the
 * create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/organization-config-rule` at version
 * 1.0.0.
 */
export const AWSConfigOrganizationConfigRule = refuseCredentials(
  awsConfigOrganizationConfigRule
    .defineSchema(awsConfigOrganizationConfigRuleItems)
    .defineOperations({
      create: async (params) => {
        const name = params.OrganizationConfigRuleName;
        await deployments.checkFree(name);
        try {
          await awsConfigClient().putOrganizationConfigRule({
            ...ruleRequest(name, params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        deployments.wasCreated(name);
      },

      // Deploy records the rule before this read, so the wait for a new rule is
      // here.
      read: async (key, context, params) => {
        const name = key.OrganizationConfigRuleName;
        const failed = await deployments.settle(name, context);
        const rule = await describeRule(name);
        const kind = params && KINDS.find((entry) => params[entry]);
        return {
          ...key,
          ...observedSettings<Settings>(
            SETTINGS,
            inFormOf(params, await liveSettings(rule)),
            params,
          ),
          // Some accounts lack the rule if the last change failed. Without its
          // settings, deploy takes that for a change and sends them again.
          ...(failed && kind && { [kind]: null }),
          Tags: await readTags(NAME, rule.OrganizationConfigRuleArn),
          OrganizationConfigRuleArn: rule.OrganizationConfigRuleArn,
        };
      },

      update: (key, patch, params, _state, context) =>
        keepContext(context, async () => {
          const name = key.OrganizationConfigRuleName;
          const rule = await describeRule(name);
          if (Object.keys(patch).some((param) => param !== "Tags")) {
            await deployments.update(name, context, async () => {
              const settings = withLive(params, await liveSettings(rule));
              const request = ruleRequest(name, settings);
              return {
                send: () =>
                  awsConfigClient().putOrganizationConfigRule(request),
                sentBack: sentBack(settings, params),
              };
            });
          }
          if ("Tags" in patch) {
            const arn = rule.OrganizationConfigRuleArn;
            await setTags(NAME, arn, params.Tags ?? {});
          }
        }),

      delete: ({ OrganizationConfigRuleName }, _state, context) =>
        deployments.delete(OrganizationConfigRuleName, context, () =>
          awsConfigClient().deleteOrganizationConfigRule({
            OrganizationConfigRuleName,
          }),
        ),

      rejectChange: (previous, desired, { replace }) => {
        if (replace) {
          return `Replacing this ${NAME} would delete its evaluation results in all accounts.`;
        }
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        const had = KINDS.find((kind) => previous[kind] !== undefined);
        if (had && desired[had] === undefined) return OTHER_KIND;
        const removed = removedMember(
          Object.fromEntries(SETTINGS.map((name) => [name, previous[name]])),
          desired,
        );
        return removed && keptSetting("organization rule", removed);
      },

      deriveParams: ({ config }) => {
        const set = KINDS.filter((kind) => isSet(config, kind));
        if (set.length === 1) return {};
        throw new Error(
          `An organization rule needs exactly one of ${KINDS.join(", ")}. The config has ${set.join(" and ") || "none"}.`,
        );
      },
    }),
  {
    reason:
      "AWS Config returns the parameters and the policy of a rule as plain text, and Notation would store the secret in its state. Let the function of the rule read the secret from Secrets Manager instead.",
  },
);

export type AWSConfigOrganizationConfigRuleInstance = InstanceType<
  typeof AWSConfigOrganizationConfigRule
>;

const ruleRequest = (OrganizationConfigRuleName: string, params: Settings) =>
  ({
    OrganizationConfigRuleName,
    ...Object.fromEntries(SETTINGS.map((name) => [name, params[name]])),
  }) as PutOrganizationConfigRuleInput;

/**
 * AWS doesn't say what an update does to a setting that it leaves out. So this
 * adds each live setting that the config doesn't have.
 */
function withLive(params: Settings, live: Settings): Settings {
  const [kind] = KINDS.filter((entry) => params[entry]);
  if (!kind || !live[kind]) throw new Error(OTHER_KIND);
  return settingsToSend<Settings>([kind, "ExcludedAccounts"], live, {}, params);
}

/** Returns the parameters of the rule as config has them if both mean the same. */
function inFormOf(params: Settings | undefined, live: Settings): Settings {
  const settings: Record<string, unknown> = { ...live };
  for (const kind of KINDS) {
    const wanted = params?.[kind]?.InputParameters;
    const actual = live[kind];
    if (!actual || typeof wanted !== "string") continue;
    if (!sameJson(actual.InputParameters, wanted)) continue;
    settings[kind] = { ...actual, InputParameters: wanted };
  }
  return settings as Settings;
}

/** Only another call returns the text of a Guard policy. */
async function liveSettings(rule: Rule): Promise<Settings> {
  const policy = rule.OrganizationCustomPolicyRuleMetadata;
  if (!policy) return rule as Settings;
  const { PolicyText } = await readOrMissing(NAME, () =>
    awsConfigClient().getOrganizationCustomRulePolicy({
      OrganizationConfigRuleName: rule.OrganizationConfigRuleName,
    }),
  );
  return {
    ...rule,
    OrganizationCustomPolicyRuleMetadata: { ...policy, PolicyText },
  } as Settings;
}

function describeRule(name: string): Promise<Rule> {
  return findInPages(
    NAME,
    async (NextToken) => {
      const output = await awsConfigClient().describeOrganizationConfigRules({
        OrganizationConfigRuleNames: [name],
        NextToken,
      });
      return {
        entries: output.OrganizationConfigRules,
        next: output.NextToken,
      };
    },
    (entry) => entry.OrganizationConfigRuleName === name,
  );
}
