import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  type CreateLogGroupInput,
  type DeleteLogGroupInput,
  type DescribeLogGroupsOutput,
} from "@notation/blueprints-aws-cloudwatch-logs";
import {
  values,
  type LogGroupRetentionInDays,
} from "@notation/blueprints-aws-cloudwatch-logs/log-group";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";

export type LambdaLogGroupSchema = AwsSchema<{
  Key: DeleteLogGroupInput;
  CreateParams: CreateLogGroupInput & {
    retentionInDays?: LogGroupRetentionInDays | null;
  };
}>;

const lambdaLogGroup = resource<LambdaLogGroupSchema>({
  type: "aws/lambda/LambdaLogGroup",
  provider: "@notation/aws/resources",
  deletes: "logs",
});

const lambdaLogGroupSchema = lambdaLogGroup.defineSchema({
  logGroupName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
    // [.-_/#A-Za-z0-9]
    physicalName: { maxLength: 512, prefix: "/aws/lambda/", base: nameBase },
  },
  /** The ARN of the KMS key that encrypts new log events. */
  kmsKeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.startsWith("arn:", "Expected the ARN of a KMS key"),
      v.maxLength(256),
    ),
  },
  tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^(?!aws:)[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,128}$/u,
            "Expected a tag key of 1 to 128 letters, digits, spaces and _ . : / = + - @ that doesn't start with aws:",
          ),
        ),
        v.pipe(
          v.string(),
          v.regex(
            /^[\p{L}\p{Z}\p{N}_.:/=+\-@]{0,256}$/u,
            "Expected a tag value of up to 256 letters, digits, spaces and _ . : / = + - @",
          ),
        ),
      ),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
  },
  /**
   * The number of days that the log group keeps its events. `null`, or no
   * value, means that the events never expire, and a log group in AWS that
   * has a retention is changed to keep its events forever. Only the values
   * in the log group blueprint are accepted. When the log group in AWS has
   * another value, the read warns about it and deploy sets the retention in
   * AWS to the configured one. While an account-level retention policy sets
   * the log group's retention, deploy doesn't compare it with the config.
   */
  retentionInDays: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.picklist(values.retentionInDays)),
    default: null,
  },
} as const);

/**
 * The CloudWatch Logs log group of a Lambda function. Deploy generates its
 * name, which starts with `/aws/lambda/`. The function's `LoggingConfig`
 * names the log group. Delete succeeds when the log group is already gone.
 *
 * Follows the blueprint `aws/cloudwatch-logs/log-group` at version 1.3.0.
 */
export const LambdaLogGroup = lambdaLogGroupSchema.defineOperations({
  create: async (params) => {
    const { retentionInDays, tags, ...input } = params;
    const logs = cloudWatchLogsClient();
    try {
      // CreateLogGroup refuses an empty map of tags.
      const hasTags = tags && Object.keys(tags).length > 0;
      await logs.createLogGroup(hasTags ? { ...input, tags } : input);
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
    if (retentionInDays == null) return;
    try {
      await logs.putRetentionPolicy({
        logGroupName: input.logGroupName,
        retentionInDays,
      });
    } catch (error) {
      throw mapToCreatedError(error);
    }
  },
  read: async (key) => {
    let logGroup: LogGroup | undefined;
    try {
      logGroup = await describeLogGroup(key.logGroupName);
    } catch (error) {
      throw mapToStandardError(error);
    }
    if (!logGroup) {
      throw new ResourceNotFoundError("Log group was not found");
    }
    // An account-level retention policy overrides the log group's own
    // retention, and AWS then returns the policy's. PutRetentionPolicy can't
    // change that value, so comparing it would plan an update on each deploy.
    if (logGroup.retentionPolicyName) return { logGroupName: key.logGroupName };
    return {
      logGroupName: key.logGroupName,
      retentionInDays: logGroup.retentionInDays ?? null,
    };
  },
  // Each param is set by its own API call, so only the calls for the
  // params in the patch are made.
  update: async (key, patch, params) => {
    const { logGroupName } = key;
    const logs = cloudWatchLogsClient();
    try {
      if ("retentionInDays" in patch) {
        const { retentionInDays } = params;
        if (retentionInDays == null) {
          await logs.deleteRetentionPolicy({ logGroupName });
        } else {
          await logs.putRetentionPolicy({ logGroupName, retentionInDays });
        }
      }
      if ("kmsKeyId" in patch) {
        const { kmsKeyId } = params;
        if (kmsKeyId) {
          await logs.associateKmsKey({ logGroupName, kmsKeyId });
        } else {
          await logs.disassociateKmsKey({ logGroupName });
        }
      }
      if ("tags" in patch) await setTags(logGroupName, params.tags ?? {});
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
  delete: async (key) => {
    const logs = cloudWatchLogsClient();
    try {
      await logs.deleteLogGroup(key);
    } catch (error) {
      const known = matchError(error, logs.deleteLogGroup);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

type LogGroup = DescribeLogGroupsOutput["logGroups"][number];

async function describeLogGroup(
  logGroupName: string,
): Promise<LogGroup | undefined> {
  const { logGroups } = await cloudWatchLogsClient().describeLogGroups({
    logGroupNamePrefix: logGroupName,
  });
  return logGroups?.find((group) => group.logGroupName === logGroupName);
}

/** Makes the log group's tags equal to `tags`. */
async function setTags(
  logGroupName: string,
  tags: Record<string, string>,
): Promise<void> {
  const logs = cloudWatchLogsClient();
  const logGroup = await describeLogGroup(logGroupName);
  if (!logGroup) throw new ResourceNotFoundError("Log group was not found");
  // `arn` ends in ":*", which the tagging calls do not accept.
  const resourceArn = logGroup.logGroupArn ?? logGroup.arn.replace(/:\*$/, "");
  const current = await logs.listTagsForResource({ resourceArn });
  const removed = Object.keys(current.tags ?? {}).filter(
    (name) => !Object.hasOwn(tags, name),
  );
  if (removed.length > 0) {
    await logs.untagResource({ resourceArn, tagKeys: removed });
  }
  if (Object.keys(tags).length > 0) {
    await logs.tagResource({ resourceArn, tags });
  }
}

export type LambdaLogGroupInstance = InstanceType<typeof LambdaLogGroup>;
