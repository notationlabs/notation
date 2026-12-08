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
import { LambdaFunctionInstance } from "../lambda";

export type LambdaLogGroupSchema = AwsSchema<{
  Key: DeleteLogGroupInput;
  CreateParams: CreateLogGroupInput & {
    retentionInDays?: LogGroupRetentionInDays | null;
  };
}>;

export type LambdaLogGroupDependencies = { lambda: LambdaFunctionInstance };

const lambdaLogGroup = resource<LambdaLogGroupSchema>({
  type: "aws/lambda/LambdaLogGroup",
  provider: "@notation/aws/resources",
});

const lambdaLogGroupSchema = lambdaLogGroup.defineSchema({
  logGroupName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
  },
  kmsKeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
  },
  /**
   * The number of days that the log group keeps its events. `null`, or no
   * value, means that the events never expire, and a log group in AWS that
   * has a retention is changed to keep its events forever. Only the values
   * in the log group blueprint are accepted. When the log group in AWS has
   * another value, the read warns about it and deploy sets the retention in
   * AWS to the configured one.
   */
  retentionInDays: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.picklist(values.retentionInDays)),
    default: null,
  },
} as const);

/**
 * The CloudWatch Logs log group of a Lambda function, named after the
 * function. Delete succeeds when the log group is already gone.
 *
 * Follows the blueprint `aws/cloudwatch-logs/log-group` at version 2.0.1.
 */
export const LambdaLogGroup = lambdaLogGroupSchema
  .defineOperations({
    create: async (params) => {
      const { retentionInDays, ...input } = params;
      const logs = cloudWatchLogsClient();
      try {
        await logs.createLogGroup(input);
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
  })
  .requireDependencies<LambdaLogGroupDependencies>()
  .deriveParams(({ deps }) => ({
    logGroupName: `/aws/lambda/${deps.lambda.output.FunctionName}`,
  }));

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
    (name) => !(name in tags),
  );
  if (removed.length > 0) {
    await logs.untagResource({ resourceArn, tagKeys: removed });
  }
  if (Object.keys(tags).length > 0) {
    await logs.tagResource({ resourceArn, tags });
  }
}

export type LambdaLogGroupInstance = InstanceType<typeof LambdaLogGroup>;
