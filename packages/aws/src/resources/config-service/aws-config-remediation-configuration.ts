// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource, sameValue } from "@notation/resource";
import type {
  DescribeRemediationConfigurationsOutput,
  PutRemediationConfigurationsInput,
} from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { canonical } from "src/resources/utils/live-form";
import { withLiveMembers } from "src/resources/utils/live-members";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { hideSentBack } from "src/resources/utils/sent-back";
import { observedSettings } from "src/resources/utils/settings";
import { AWSConfigConfigRule } from "./aws-config-config-rule";
import { keptSetting, readOnly } from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () =>
      import("@notation/blueprints-aws-config-service/remediation-configuration"),
  )
).values;

const NAME = "AWSConfigRemediationConfiguration";

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const parametersValue = v.pipe(
  v.record(
    v.string(),
    v.union([
      /** The ID of the resource that breaks the rule. */
      v.strictObject({
        ResourceValue: v.strictObject({
          Value: v.picklist(values["Parameters[].ResourceValue.Value"]),
        }),
      }),
      /** The same values for each resource. */
      v.strictObject({
        StaticValue: v.strictObject({
          Values: v.pipe(
            v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
            v.maxLength(25),
          ),
        }),
      }),
    ]),
  ),
  v.maxEntries(25),
);

const executionControlsValue = v.strictObject({
  SsmControls: v.optional(
    v.strictObject({
      /** Constraint: 1 to 100 */
      ConcurrentExecutionRatePercentage: v.optional(whole(1, 100)),
      /** Constraint: 1 to 100 */
      ErrorPercentage: v.optional(whole(1, 100)),
    }),
  ),
});

export type AWSConfigRemediationConfigurationKey = {
  ConfigRuleName: string;
};

export type AWSConfigRemediationConfigurationUpdateParams = {
  TargetType: (typeof values)["TargetType"][number];
  TargetId: string;
  TargetVersion?: string;
  Parameters?: v.InferOutput<typeof parametersValue>;
  Automatic?: boolean;
  ExecutionControls?: v.InferOutput<typeof executionControlsValue>;
  MaximumAutomaticAttempts?: number;
  RetryAttemptSeconds?: number;
};

export type AWSConfigRemediationConfigurationCreateParams =
  AWSConfigRemediationConfigurationKey &
    AWSConfigRemediationConfigurationUpdateParams & { ResourceType?: string };

export type AWSConfigRemediationConfigurationReadResult = {
  Arn?: string;
};

export type AWSConfigRemediationConfigurationSchema = {
  Key: AWSConfigRemediationConfigurationKey;
  CreateParams: AWSConfigRemediationConfigurationCreateParams;
  UpdateParams: AWSConfigRemediationConfigurationUpdateParams;
  ReadResult: AWSConfigRemediationConfigurationReadResult;
};

const awsConfigRemediationConfiguration =
  resource<AWSConfigRemediationConfigurationSchema>({
    type: "aws/config-service/AWSConfigRemediationConfiguration",
    provider: "@notation/aws/resources/config-service",
    deletes: false,
    requireCreateResult: true,
    untested: true,
    // AWS Config refuses to delete a rule that has a remediation.
    blocksDeleteOf: [AWSConfigConfigRule.type],
  });

const awsConfigRemediationConfigurationItems = {
  /**
   * The name of the rule whose resources this repairs.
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
  /** What repairs a resource. Always `SSM_DOCUMENT`. */
  TargetType: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.TargetType),
  },
  /**
   * The name of the Automation document of Systems Manager.
   *
   * Constraint: 1 to 256 characters
   */
  TargetId: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  /** The version of the document. */
  TargetVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The parameters of the document, by name. They must not contain secrets.
   *
   * Constraint: 0 to 25 entries
   */
  Parameters: {
    propertyType: "param",
    presence: "optional",
    value: parametersValue,
  },
  /** The type of the resources, such as `AWS::S3::Bucket`. */
  ResourceType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
    rejectReplace: () =>
      "AWS doesn't document whether an update can change ResourceType. Set it back, or destroy the remediation first and deploy it again.",
  },
  /** Whether AWS Config repairs a resource by itself. Otherwise, somebody has to start each repair. */
  Automatic: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** How many resources to repair at once, and how many errors stop the repairs. */
  ExecutionControls: {
    propertyType: "param",
    presence: "optional",
    value: executionControlsValue,
  },
  /**
   * After how many failed repairs of a resource AWS Config stops. AWS uses 5
   * unless you set it.
   *
   * Constraint: 1 to 25
   */
  MaximumAutomaticAttempts: {
    propertyType: "param",
    presence: "optional",
    value: whole(1, 25),
  },
  /**
   * In how many seconds the failed repairs have to happen. AWS uses 60 unless
   * you set it.
   *
   * Constraint: 1 to 2678000
   */
  RetryAttemptSeconds: {
    propertyType: "param",
    presence: "optional",
    value: whole(1, 2_678_000),
  },
  /** The ARN of the remediation. */
  Arn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "TargetVersion",
  "Parameters",
  "Automatic",
  "ExecutionControls",
  "MaximumAutomaticAttempts",
  "RetryAttemptSeconds",
] as const;

/** The order of the values of a parameter can mean something to the document. */
const ORDERED = new Set(["Values"]);

type Params = AWSConfigRemediationConfigurationUpdateParams;
type Remediation = NonNullable<
  DescribeRemediationConfigurationsOutput["RemediationConfigurations"]
>[number];
type Request = NonNullable<
  PutRemediationConfigurationsInput["RemediationConfigurations"]
>[number];

/**
 * Untested. Replacement is disabled. Repairs the resources that break a rule of
 * AWS Config. Deploy reads the remediation before it creates it, and refuses one
 * that exists. If someone else creates it between the read and the create,
 * deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/remediation-configuration` at
 * version 1.0.0.
 */
export const AWSConfigRemediationConfiguration = refuseCredentials(
  awsConfigRemediationConfiguration
    .defineSchema(awsConfigRemediationConfigurationItems)
    .defineOperations({
      create: async (params) => {
        const name = params.ConfigRuleName;
        if (await orMissing(describeRemediation(name))) {
          throw new Error(
            `Refusing to take over the existing remediation of the rule ${name}. An interrupted deploy can have made it. If you don't need it, delete it and deploy again.`,
          );
        }
        let problem;
        try {
          problem = await putRemediation({
            ...requestOf(name, params),
            ResourceType: params.ResourceType,
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        if (problem) throw failure("create", name, problem);
      },

      read: async (key, _context, params) => {
        const live = await describeRemediation(key.ConfigRuleName);
        return {
          ...key,
          TargetType: live.TargetType as Params["TargetType"],
          TargetId: live.TargetId as string,
          ...observedSettings<Params>(
            [
              "TargetVersion",
              "Automatic",
              "ExecutionControls",
              "MaximumAutomaticAttempts",
              "RetryAttemptSeconds",
            ],
            live as Params,
            params,
          ),
          ...(params?.Parameters && {
            Parameters: sameParameters(params.Parameters, live.Parameters)
              ? params.Parameters
              : ((live.Parameters ?? {}) as Params["Parameters"]),
          }),
          Arn: live.Arn,
        };
      },

      update: async ({ ConfigRuleName: name }, patch, params, state) => {
        if (Object.keys(patch).length === 0) return;
        const removed = KEPT.find(
          (param) => param in patch && params[param] === undefined,
        );
        if (removed) throw new Error(keptSetting("remediation", removed));
        const live = await describeRemediation(name);
        // AWS doesn't say what an update does to a setting that it leaves out.
        const sent: Params = { ...params };
        const sentBack: unknown[] = [];
        for (const param of KEPT) {
          if (params[param] !== undefined) continue;
          Object.assign(sent, { [param]: live[param] });
          sentBack.push(live[param]);
        }
        if (params.ExecutionControls) {
          sent.ExecutionControls = withLiveMembers<Params["ExecutionControls"]>(
            live.ExecutionControls,
            state.ExecutionControls,
            params.ExecutionControls,
          );
        }
        try {
          const problem = await change(() =>
            putRemediation({
              ...requestOf(name, sent),
              ResourceType: live.ResourceType,
            }),
          );
          if (problem) throw failure("update", name, problem);
        } catch (error) {
          throw hideSentBack(error, sentBack);
        }
      },

      delete: async ({ ConfigRuleName }) => {
        const live = await orMissing(describeRemediation(ConfigRuleName));
        if (!live) return;
        // AWS Config refuses this while a repair runs, and deploy tries again.
        await remove(() =>
          awsConfigClient().deleteRemediationConfiguration({
            ConfigRuleName,
            ResourceType: live.ResourceType,
          }),
        );
      },

      rejectChange: (previous, desired, { replace }) => {
        if (replace) {
          return `Replacing this ${NAME} would leave resources that break the rule unrepaired until the new one exists.`;
        }
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        const removed = removedParam(previous, desired, KEPT);
        return removed && keptSetting("remediation", removed);
      },
    }),
  {
    reason:
      "AWS Config returns the parameters of a remediation as plain text, and Notation would store the secret in its state. Let the document read the secret from Secrets Manager instead.",
  },
);

export type AWSConfigRemediationConfigurationInstance = InstanceType<
  typeof AWSConfigRemediationConfiguration
>;

const requestOf = (ConfigRuleName: string, params: Params): Request => ({
  ConfigRuleName,
  TargetType: params.TargetType,
  TargetId: params.TargetId,
  TargetVersion: params.TargetVersion,
  Parameters: params.Parameters,
  Automatic: params.Automatic,
  ExecutionControls: params.ExecutionControls,
  MaximumAutomaticAttempts: params.MaximumAutomaticAttempts,
  RetryAttemptSeconds: params.RetryAttemptSeconds,
});

const sameParameters = (config: unknown, live: unknown) =>
  sameValue(canonical(config, ORDERED), canonical(live ?? {}, ORDERED));

/** Returns why AWS Config refused, because it answers such a request with 200. */
async function putRemediation(request: Request): Promise<string | undefined> {
  const { FailedBatches = [] } =
    await awsConfigClient().putRemediationConfigurations({
      RemediationConfigurations: [request],
    });
  if (FailedBatches.length === 0) return undefined;
  // The batch also has the request, whose values don't belong in an error.
  return FailedBatches[0]!.FailureMessage ?? "It gave no reason.";
}

const failure = (action: string, name: string, problem: string) =>
  new Error(
    `AWS Config couldn't ${action} the remediation of the rule ${name}: ${problem}`,
  );

const describeRemediation = (name: string): Promise<Remediation> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeRemediationConfigurations({
      ConfigRuleNames: [name],
    });
    return output.RemediationConfigurations;
  });
