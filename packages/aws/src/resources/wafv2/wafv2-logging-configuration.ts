// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceDeletionRefusedError } from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { wafv2Client } from "./client";
import { notReady } from "./shared";
import { WAFV2WebACL } from "./wafv2-web-acl";

const NAME = "WAFV2LoggingConfiguration";

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/logging-configuration"),
  )
).values;

const nothing = v.strictObject({});

const exactlyOne = <T extends v.GenericSchema<object>>(
  what: string,
  schema: T,
) =>
  v.pipe(
    schema,
    v.check(
      (value) =>
        Object.values(value).filter((member) => member !== undefined).length ===
        1,
      `Expected exactly one ${what}`,
    ),
  );

const redactedField = exactlyOne(
  "part of the request",
  v.strictObject({
    SingleHeader: v.optional(
      v.strictObject({
        Name: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
      }),
    ),
    UriPath: v.optional(nothing),
    QueryString: v.optional(nothing),
    Method: v.optional(nothing),
  }),
);

const condition = exactlyOne(
  "condition",
  v.strictObject({
    ActionCondition: v.optional(
      v.strictObject({
        Action: v.picklist(
          values["LoggingFilter.Filters[].Conditions[].ActionCondition.Action"],
        ),
      }),
    ),
    LabelNameCondition: v.optional(
      v.strictObject({
        LabelName: v.pipe(
          v.string(),
          v.regex(
            /^[\w\-:]{1,1024}$/,
            "Expected up to 1,024 letters, digits and _ - :",
          ),
        ),
      }),
    ),
  }),
);

const loggingFilter = v.strictObject({
  Filters: v.pipe(
    v.array(
      v.strictObject({
        Behavior: v.picklist(values["LoggingFilter.Filters[].Behavior"]),
        Requirement: v.picklist(values["LoggingFilter.Filters[].Requirement"]),
        Conditions: v.pipe(v.array(condition), v.minLength(1)),
      }),
    ),
    v.minLength(1),
  ),
  DefaultBehavior: v.picklist(values["LoggingFilter.DefaultBehavior"]),
});

type Settings = {
  LogDestinationConfigs: string[];
  RedactedFields?: v.InferOutput<typeof redactedField>[];
  LoggingFilter?: v.InferOutput<typeof loggingFilter>;
};

export type WAFV2LoggingConfigurationKey = { ResourceArn: string };

export type WAFV2LoggingConfigurationSchema = {
  Key: WAFV2LoggingConfigurationKey;
  CreateParams: WAFV2LoggingConfigurationKey & Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const wafv2LoggingConfiguration = resource<WAFV2LoggingConfigurationSchema>({
  type: "aws/wafv2/WAFV2LoggingConfiguration",
  provider: "@notation/aws/resources/wafv2",
  // The logs that AWS WAF has already delivered stay.
  deletes: false,
  untested: true,
  // PutLoggingConfiguration replaces a configuration that someone else made.
  requireCreateResult: true,
  blocksDeleteOf: [WAFV2WebACL.type],
});

const wafv2LoggingConfigurationSchema = wafv2LoggingConfiguration.defineSchema({
  /** The ARN of the web ACL. */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^arn:[^:]+:wafv2:[^:]+:\d{12}:[^/]+\/webacl\/.+$/,
        "Expected the ARN of a web ACL",
      ),
    ),
  },
  /**
   * Where the logs go: the ARN of one log group, S3 bucket or Firehose stream,
   * whose name starts with `aws-waf-logs-`.
   */
  LogDestinationConfigs: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.maxLength(2_048),
          v.regex(
            /^arn:[^:]+:(logs|s3|firehose):.*[:/]aws-waf-logs-[^:*]*$/,
            "Expected the ARN of a log group, an S3 bucket or a Firehose stream whose name starts with aws-waf-logs-, without :* at the end",
          ),
        ),
      ),
      v.length(1, "Expected exactly one destination"),
    ),
  },
  /** The parts of a request that the logs leave out. */
  RedactedFields: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.array(redactedField), v.maxLength(100)),
    default: [],
  },
  /** Which requests the logs keep. Without it, they keep all of them. */
  LoggingFilter: {
    propertyType: "param",
    presence: "optional",
    value: loggingFilter,
  },
} as const);

/**
 * Untested. Replacement is disabled. Writes the requests that a web ACL checks
 * to a log. Create fails when the web ACL already has a logging configuration,
 * and deploy doesn't take it over. Update and delete refuse a configuration
 * that AWS Firewall Manager manages. Delete succeeds when the configuration or
 * the web ACL is already gone.
 *
 * Follows the blueprint `aws/wafv2/logging-configuration` at version 1.0.0.
 */
export const WAFV2LoggingConfiguration =
  wafv2LoggingConfigurationSchema.defineOperations({
    // AWS WAF can't make the write depend on there being no configuration. One
    // that someone makes between the read and the put is lost.
    create: async (params) => {
      if (await orMissing(getConfiguration(params))) {
        throw new Error(
          `The web ACL ${params.ResourceArn} already has a logging configuration, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check it in AWS WAF. Turn logging off there and deploy again only if it is yours.`,
        );
      }
      const waf = wafv2Client();
      try {
        await waf.putLoggingConfiguration(putRequest(params, params));
      } catch (error) {
        const known = matchError(error, waf.putLoggingConfiguration);
        throw (
          notReady(error, {
            what: "the web ACL and the destination of its logs",
            advice: "Check that both ARNs exist and are in the same region.",
          }) ?? mapToStandardCreateError(error, { known })
        );
      }
    },

    read: async ({ ResourceArn }, _context, params) => {
      const live = await getConfiguration({ ResourceArn });
      return {
        ResourceArn,
        LogDestinationConfigs: live.LogDestinationConfigs,
        RedactedFields:
          inConfigForm(params?.RedactedFields, live.RedactedFields) ??
          (live.RedactedFields as Settings["RedactedFields"]) ??
          [],
        // Config that sets no filter leaves the live one as it is.
        ...(params?.LoggingFilter && {
          LoggingFilter: inConfigForm(params.LoggingFilter, live.LoggingFilter),
        }),
      } as Settings & WAFV2LoggingConfigurationKey;
    },

    update: async (key, patch, params) => {
      const live = await getConfiguration(key);
      if (live.ManagedByFirewallManager) {
        throw new Error(firewallManager(key.ResourceArn));
      }
      await change(() =>
        wafv2Client().putLoggingConfiguration(
          putRequest(key, {
            ...params,
            // AWS WAF removes what the request leaves out.
            LoggingFilter:
              "LoggingFilter" in patch
                ? params.LoggingFilter
                : (params.LoggingFilter ?? live.LoggingFilter),
          }),
        ),
      );
    },

    delete: async (key) => {
      const live = await orMissing(getConfiguration(key));
      if (!live) return;
      if (live.ManagedByFirewallManager) {
        throw new ResourceDeletionRefusedError(
          firewallManager(key.ResourceArn),
        );
      }
      await remove(() =>
        wafv2Client().deleteLoggingConfiguration({
          ResourceArn: key.ResourceArn,
          ...kind,
        }),
      );
    },
  });

export type WAFV2LoggingConfigurationInstance = InstanceType<
  typeof WAFV2LoggingConfiguration
>;

/** AWS names its own configurations of the same web ACL with other values. */
const kind = { LogType: "WAF_LOGS", LogScope: "CUSTOMER" } as const;

const putRequest = (
  { ResourceArn }: WAFV2LoggingConfigurationKey,
  settings: Settings,
) => ({
  LoggingConfiguration: {
    ResourceArn,
    LogDestinationConfigs: settings.LogDestinationConfigs,
    RedactedFields: settings.RedactedFields?.length
      ? settings.RedactedFields
      : undefined,
    LoggingFilter: settings.LoggingFilter,
    ...kind,
  },
});

const getConfiguration = async ({
  ResourceArn,
}: WAFV2LoggingConfigurationKey) =>
  (
    await readOrMissing(NAME, () =>
      wafv2Client().getLoggingConfiguration({ ResourceArn, ...kind }),
    )
  ).LoggingConfiguration;

const firewallManager = (arn: string) =>
  `AWS Firewall Manager now manages the logging configuration of ${arn}, and only it can change or delete the configuration. Change it in Firewall Manager, then try again.`;
