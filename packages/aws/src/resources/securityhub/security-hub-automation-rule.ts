// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { BatchGetAutomationRulesOutput } from "@notation/blueprints-aws-securityhub";
import { securityHubClient } from "src/resources/securityhub/client";
import { change, orMissing, removedParam } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, type Tags } from "src/resources/utils/tags";
import {
  allEntries,
  isMissing,
  keptSetting,
  readTags,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "securityhub",
    () => import("@notation/blueprints-aws-securityhub/automation-rule"),
  )
).values;

const NAME = "SecurityHubAutomationRule";

const text = v.pipe(v.string(), v.regex(/\S/));
const limit = v.optional(v.number());
const percentage = v.optional(
  v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100)),
);

/** Conditions on a text. */
const texts = v.optional(
  v.array(
    v.strictObject({
      Value: v.optional(text),
      Comparison: v.optional(
        v.picklist(values["Criteria.ProductArn[].Comparison"]),
      ),
    }),
  ),
);
/** Conditions on the value of a key. */
const entries = v.optional(
  v.array(
    v.strictObject({
      Key: v.optional(text),
      Value: v.optional(text),
      Comparison: v.optional(
        v.picklist(values["Criteria.ResourceTags[].Comparison"]),
      ),
    }),
  ),
);
/** Conditions on a time: a start and an end, or a number of days. */
const times = v.optional(
  v.array(
    v.strictObject({
      Start: v.optional(text),
      End: v.optional(text),
      DateRange: v.optional(
        v.strictObject({
          Value: v.optional(v.pipe(v.number(), v.integer())),
          Unit: v.optional(
            v.picklist(values["Criteria.CreatedAt[].DateRange.Unit"]),
          ),
          Comparison: v.optional(
            v.picklist(values["Criteria.CreatedAt[].DateRange.Comparison"]),
          ),
        }),
      ),
    }),
  ),
);
/** Conditions on a number. */
const numbers = v.optional(
  v.array(
    v.strictObject({
      Gte: limit,
      Lte: limit,
      Eq: limit,
      Gt: limit,
      Lt: limit,
    }),
  ),
);

const criteriaValue = v.strictObject({
  ProductArn: texts,
  AwsAccountId: texts,
  Id: texts,
  GeneratorId: texts,
  Type: texts,
  FirstObservedAt: times,
  LastObservedAt: times,
  CreatedAt: times,
  UpdatedAt: times,
  Confidence: numbers,
  Criticality: numbers,
  Title: texts,
  Description: texts,
  SourceUrl: texts,
  ProductName: texts,
  CompanyName: texts,
  SeverityLabel: texts,
  ResourceType: texts,
  ResourceId: texts,
  ResourcePartition: texts,
  ResourceRegion: texts,
  ResourceTags: entries,
  ResourceDetailsOther: entries,
  ComplianceStatus: texts,
  ComplianceSecurityControlId: texts,
  ComplianceAssociatedStandardsId: texts,
  VerificationState: texts,
  WorkflowStatus: texts,
  RecordState: texts,
  RelatedFindingsProductArn: texts,
  RelatedFindingsId: texts,
  NoteText: texts,
  NoteUpdatedAt: times,
  NoteUpdatedBy: texts,
  UserDefinedFields: entries,
  ResourceApplicationArn: texts,
  ResourceApplicationName: texts,
  AwsAccountName: texts,
  ResourceProvider: texts,
  ResourceOwnerAccountId: texts,
  ResourceOwnerOrgId: texts,
});

const actionsValue = v.pipe(
  v.array(
    v.strictObject({
      Type: v.picklist(values["Actions[].Type"]),
      /** The fields of the finding to change, and their new values. */
      FindingFieldsUpdate: v.strictObject({
        Note: v.optional(v.strictObject({ Text: text, UpdatedBy: text })),
        Severity: v.optional(
          v.strictObject({
            Normalized: percentage,
            Product: v.optional(v.number()),
            Label: v.optional(
              v.picklist(
                values["Actions[].FindingFieldsUpdate.Severity.Label"],
              ),
            ),
          }),
        ),
        VerificationState: v.optional(
          v.picklist(values["Actions[].FindingFieldsUpdate.VerificationState"]),
        ),
        Confidence: percentage,
        Criticality: percentage,
        Types: v.optional(v.array(text)),
        UserDefinedFields: v.optional(v.record(v.string(), v.string())),
        Workflow: v.optional(
          v.strictObject({
            Status: v.optional(
              v.picklist(
                values["Actions[].FindingFieldsUpdate.Workflow.Status"],
              ),
            ),
          }),
        ),
        RelatedFindings: v.optional(
          v.array(v.strictObject({ ProductArn: text, Id: text })),
        ),
      }),
    }),
  ),
  v.length(1),
);

export type SecurityHubAutomationRuleKey = {
  RuleArn: string;
};

export type SecurityHubAutomationRuleUpdateParams = {
  RuleName: string;
  Description: string;
  RuleOrder: number;
  RuleStatus?: (typeof values)["RuleStatus"][number];
  IsTerminal?: boolean;
  Criteria: v.InferOutput<typeof criteriaValue>;
  Actions: v.InferOutput<typeof actionsValue>;
  Tags?: Tags;
};

export type SecurityHubAutomationRuleCreateParams =
  SecurityHubAutomationRuleUpdateParams;

export type SecurityHubAutomationRuleSchema = {
  Key: SecurityHubAutomationRuleKey;
  CreateParams: SecurityHubAutomationRuleCreateParams;
  UpdateParams: SecurityHubAutomationRuleUpdateParams;
  ReadResult: {};
};

const securityHubAutomationRule = resource<SecurityHubAutomationRuleSchema>({
  type: "aws/securityhub/SecurityHubAutomationRule",
  provider: "@notation/aws/resources/securityhub",
  deletes: false,
  untested: true,
});

const securityHubAutomationRuleItems = {
  /** The ARN of the rule. */
  RuleArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the rule.
   *
   * Constraint: matching \S
   */
  RuleName: { propertyType: "param", presence: "required", value: text },
  /**
   * What the rule is for.
   *
   * Constraint: matching \S
   */
  Description: { propertyType: "param", presence: "required", value: text },
  /**
   * The place of the rule in the order. Rules run from the lowest number to the
   * highest, and a later rule can overwrite what an earlier one changed.
   *
   * Constraint: 1 to 1000
   */
  RuleOrder: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000)),
  },
  /** `DISABLED` pauses the rule. */
  RuleStatus: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.RuleStatus),
  },
  /** Whether Security Hub CSPM stops after this rule for a finding that matches it. */
  IsTerminal: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Which findings match, by the field of the finding. */
  Criteria: {
    propertyType: "param",
    presence: "required",
    value: criteriaValue,
  },
  /** What the rule changes in a finding. Has exactly one entry. */
  Actions: { propertyType: "param", presence: "required", value: actionsValue },
  /**
   * The tags of the rule.
   *
   * Constraint: up to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = ["RuleStatus", "IsTerminal"] as const;

type Params = SecurityHubAutomationRuleUpdateParams;
type Rule = NonNullable<BatchGetAutomationRulesOutput["Rules"]>[number];

/**
 * Untested. Replacement is disabled. Changes the findings of Security Hub CSPM
 * that match its criteria. Deploy looks for a rule with the same name before it
 * creates one, and refuses it. AWS doesn't document what happens if someone else
 * creates it between the two calls.
 *
 * Follows the blueprint `aws/securityhub/automation-rule` at version 1.0.0.
 */
export const SecurityHubAutomationRule = securityHubAutomationRule
  .defineSchema(securityHubAutomationRuleItems)
  .defineOperations({
    create: async (params) => {
      const rules = (await orMissing(listRules())) ?? [];
      if (rules.some(({ RuleName }) => RuleName === params.RuleName)) {
        throw new Error(
          `Refusing to create a second ${NAME} named ${params.RuleName}. An interrupted deploy can have made the first one. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
        );
      }
      let output;
      try {
        output = await securityHubClient().createAutomationRule({
          ...settingsOf(params),
          Tags: tagMap(params.Tags),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!output.RuleArn) {
        throw new Error(
          "CreateAutomationRule returned no RuleArn. Check your rules before you deploy again.",
        );
      }
      return { RuleArn: output.RuleArn };
    },

    read: async (key, _context, params) => {
      const live = await readRule(key);
      return {
        ...key,
        RuleName: live.RuleName as string,
        Description: live.Description as string,
        RuleOrder: live.RuleOrder as number,
        ...observedSettings<Params>(KEPT, live as Params, params),
        Criteria: inConfigForm(
          params?.Criteria ?? {},
          live.Criteria,
        ) as Params["Criteria"],
        Actions: (params
          ? inConfigForm(params.Actions, live.Actions)
          : live.Actions) as Params["Actions"],
        Tags: await readTags(NAME, key.RuleArn),
      };
    },

    update: async ({ RuleArn }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const removed = KEPT.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (removed) throw new Error(keptSetting("rule", removed));
        // AWS doesn't say what an update does to a setting that it leaves out.
        const live = await readRule({ RuleArn });
        const output = await change(() =>
          securityHubClient().batchUpdateAutomationRules({
            UpdateAutomationRulesRequestItems: [
              {
                RuleArn,
                ...settingsOf({
                  ...params,
                  RuleStatus: params.RuleStatus ?? live.RuleStatus,
                  IsTerminal: params.IsTerminal ?? live.IsTerminal,
                }),
              },
            ],
          }),
        );
        const problem = problemOf(output);
        if (problem) {
          throw new Error(
            `Security Hub CSPM couldn't update the rule ${RuleArn}: ${problem}`,
          );
        }
      }
      if ("Tags" in patch) await setTags(NAME, RuleArn, params.Tags);
    },

    delete: async ({ RuleArn }) => {
      let output;
      try {
        output = await securityHubClient().batchDeleteAutomationRules({
          AutomationRulesArns: [RuleArn],
        });
      } catch (error) {
        if (isMissing(error)) return;
        throw mapToStandardError(error);
      }
      const problem = problemOf(output);
      if (!problem || !(await ruleExists(RuleArn))) return;
      throw new ResourceDeletionRefusedError(
        `Security Hub CSPM didn't delete the rule ${RuleArn}: ${problem}`,
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would leave new findings unchanged until the new rule exists.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("rule", removed);
    },
  });

export type SecurityHubAutomationRuleInstance = InstanceType<
  typeof SecurityHubAutomationRule
>;

const settingsOf = (params: Params) => ({
  RuleName: params.RuleName,
  Description: params.Description,
  RuleOrder: params.RuleOrder,
  RuleStatus: params.RuleStatus,
  IsTerminal: params.IsTerminal,
  Criteria: params.Criteria,
  Actions: params.Actions,
});

/** Why a call that answered without an error did nothing for the rule. */
function problemOf(output: {
  UnprocessedAutomationRules?: {
    ErrorCode?: number;
    ErrorMessage?: string;
  }[];
}): string | undefined {
  const [failed] = output.UnprocessedAutomationRules ?? [];
  return (
    failed &&
    `${failed.ErrorMessage ?? "It gave no reason."} (${failed.ErrorCode ?? "no code"})`
  );
}

const listRules = () =>
  allEntries(NAME, async (NextToken) => {
    const page = await securityHubClient().listAutomationRules({ NextToken });
    return { entries: page.AutomationRulesMetadata, next: page.NextToken };
  });

const ruleExists = async (RuleArn: string): Promise<boolean> =>
  ((await orMissing(listRules())) ?? []).some(
    (rule) => rule.RuleArn === RuleArn,
  );

/**
 * AWS doesn't document how BatchGetAutomationRules reports a missing rule. So if
 * it doesn't return the rule, this looks in the list whether it exists.
 */
async function readRule({
  RuleArn,
}: SecurityHubAutomationRuleKey): Promise<Rule> {
  let output: Partial<BatchGetAutomationRulesOutput> = {};
  try {
    output = await securityHubClient().batchGetAutomationRules({
      AutomationRulesArns: [RuleArn],
    });
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
  }
  const rule = output.Rules?.find((entry) => entry.RuleArn === RuleArn);
  if (rule) return rule;
  if (!(await ruleExists(RuleArn))) {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  throw new Error(
    `Security Hub CSPM has the rule ${RuleArn}, but couldn't read it: ${problemOf(output) ?? "It gave no reason."}`,
  );
}
