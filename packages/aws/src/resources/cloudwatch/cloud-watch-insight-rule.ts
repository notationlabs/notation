// Checking level: untested
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import type {
  DeleteInsightRulesOutput,
  DescribeInsightRulesOutput,
} from "@notation/blueprints-aws-cloudwatch";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import { change, orMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { resourceArn } from "src/resources/utils/resource-arn";
import { tagList, type Tags } from "src/resources/utils/tags";
import { cloudWatchClient } from "./client";
import { readTags, setTags, takeoverRefusal } from "./shared";

/** The definition of a rule, such as `{ Schema, LogGroupNames, LogFormat, Contribution, AggregateOn }`. */
export type CloudWatchInsightRuleDefinition = Record<string, any>;

type Settings = {
  Definition: CloudWatchInsightRuleDefinition;
  State: "ENABLED" | "DISABLED";
  ApplyOnTransformedLogs?: boolean;
  Tags?: Tags;
};

export type CloudWatchInsightRuleSchema = {
  Key: { Name: string };
  CreateParams: { Name: string } & Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const NAME = "CloudWatchInsightRule";

const cloudWatchInsightRule = resource<CloudWatchInsightRuleSchema>({
  type: "aws/cloudwatch/CloudWatchInsightRule",
  provider: "@notation/aws/resources/cloudwatch",
  deletes: "historical contributor data",
  // PutInsightRule changes a rule that exists, whoever made it.
  requireCreateResult: true,
  untested: true,
});

/**
 * Untested. Replacement is disabled. A Contributor Insights rule of your own,
 * which finds the top contributors in log groups. Create fails if the name is
 * taken. If someone else creates a rule with the name between the read and the
 * create, deploy overwrites it. Managed rules aren't supported.
 *
 * Follows the blueprints `aws/cloudwatch/insight-rule` and `aws/cloudwatch/tags`
 * at version 1.0.0.
 */
export const CloudWatchInsightRule = refuseCredentials(
  cloudWatchInsightRule
    .defineSchema({
      /**
       * The name of the rule.
       *
       * Constraint: 1 to 128 characters. CloudWatch accepts more characters
       * than these, but deploy finds the tags by an ARN that has the name.
       */
      Name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.pipe(
          v.string(),
          v.regex(
            /^[\w.@+=,-]{1,128}$/,
            "Expected 1 to 128 letters, digits and . _ - @ + = and commas",
          ),
        ),
      },
      /**
       * Which logs the rule reads and what it counts, in the form that
       * CloudWatch documents. It must not contain secrets.
       *
       * Constraint: at most 8192 ASCII characters as JSON
       */
      Definition: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(
          v.record(v.string(), v.any()),
          v.check(
            (definition) =>
              /^[\x00-\x7F]{1,8192}$/.test(JSON.stringify(definition)),
            "Expected at most 8192 ASCII characters",
          ),
        ),
      },
      /** Whether the rule runs. A rule that runs costs money. */
      State: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(["ENABLED", "DISABLED"]),
      },
      /** Whether the rule reads the log events after their transformation. */
      ApplyOnTransformedLogs: {
        propertyType: "param",
        presence: "optional",
        value: v.boolean(),
      },
      /**
       * The tags of the rule.
       *
       * Default: `{}`.
       */
      Tags: {
        propertyType: "param",
        presence: "optional",
        default: {},
        value: tagsValue,
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        const { Name } = params;
        if (await orMissing(findRule(Name))) {
          throw takeoverRefusal("a Contributor Insights rule", Name);
        }
        try {
          await cloudWatchClient().putInsightRule({
            ...putRequest(Name, params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      },

      read: async (key, _context, params) => {
        const live = await findRule(key.Name);
        const definition = parsed(live.Definition);
        return {
          ...key,
          Definition: sameValue(definition, params?.Definition)
            ? params!.Definition
            : definition,
          State: live.State as Settings["State"],
          ...(params?.ApplyOnTransformedLogs !== undefined && {
            ApplyOnTransformedLogs: live.ApplyOnTransformedLogs ?? false,
          }),
          Tags: await readTags(await ruleArn(key.Name)),
        };
      },

      update: async ({ Name }, patch, params) => {
        // A missing rule fails here. A put would make a new one.
        const live = await findRule(Name);
        if ("Definition" in patch || "ApplyOnTransformedLogs" in patch) {
          await change(() =>
            cloudWatchClient().putInsightRule(
              putRequest(Name, {
                ...params,
                // The calls below change the state.
                State: (live.State ?? params.State) as Settings["State"],
                // AWS doesn't say what an update does to a setting that it
                // leaves out.
                ApplyOnTransformedLogs:
                  params.ApplyOnTransformedLogs ??
                  ("ApplyOnTransformedLogs" in patch
                    ? false
                    : live.ApplyOnTransformedLogs),
              }),
            ),
          );
        }
        if (live.State !== params.State) await setState(Name, params.State);
        if ("Tags" in patch) {
          await setTags(await ruleArn(Name), params.Tags ?? {});
        }
      },

      delete: async ({ Name }) => {
        const { Failures } = await change(() =>
          cloudWatchClient().deleteInsightRules({ RuleNames: [Name] }),
        );
        if (!Failures?.length) return;
        // AWS doesn't say how it reports a rule that is already gone.
        if (await orMissing(findRule(Name))) {
          throw refusedBy("delete", Name, Failures);
        }
      },
    }),
  {
    reason:
      "CloudWatch returns the definition of a rule as plain text, and Notation would store the secret in its state.",
  },
);

export type CloudWatchInsightRuleInstance = InstanceType<
  typeof CloudWatchInsightRule
>;

type Rule = NonNullable<DescribeInsightRulesOutput["InsightRules"]>[number];
type Failures = DeleteInsightRulesOutput["Failures"];

const ruleArn = (Name: string) =>
  resourceArn(
    "arn:{partition}:cloudwatch:{region}:{account}:insight-rule/{Name}",
    { Name },
  );

const putRequest = (RuleName: string, params: Settings) => ({
  RuleName,
  RuleDefinition: JSON.stringify(params.Definition),
  RuleState: params.State,
  ApplyOnTransformedLogs: params.ApplyOnTransformedLogs,
});

function parsed(text: string): CloudWatchInsightRuleDefinition {
  try {
    return JSON.parse(text);
  } catch {
    return { unreadable: text };
  }
}

/** The service has no call that reads one rule. */
async function findRule(name: string): Promise<Rule> {
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await change(() =>
      cloudWatchClient().describeInsightRules({ NextToken }),
    );
    const found = page.InsightRules?.find((rule) => rule.Name === name);
    if (found) return found;
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list of rules returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  throw new ResourceNotFoundError(`${NAME} was not found`);
}

async function setState(name: string, state: Settings["State"]) {
  const client = cloudWatchClient();
  const request = { RuleNames: [name] };
  const { Failures } = await change(() =>
    state === "ENABLED"
      ? client.enableInsightRules(request)
      : client.disableInsightRules(request),
  );
  if (Failures?.length) {
    const verb = state === "ENABLED" ? "enable" : "disable";
    throw refusedBy(verb, name, Failures);
  }
}

/** These calls succeed even if they couldn't change the rule. */
const refusedBy = (verb: string, name: string, failures: Failures) =>
  new Error(
    `CloudWatch couldn't ${verb} the rule ${name}: ${failures
      .map(({ FailureCode, FailureDescription }) =>
        [FailureCode, FailureDescription].filter(Boolean).join(": "),
      )
      .join("; ")}`,
  );
