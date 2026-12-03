import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import * as sdk from "@aws-sdk/client-cloudwatch-logs";
import {
  errors,
  type LogGroupRetentionInDays,
} from "@notation/blueprints/aws/logs/log-group";
import { send, sendCreate } from "src/api/send";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { AwsSchema } from "src/resources/utils/types";
import { LambdaFunctionInstance } from "../lambda";

export type LambdaLogGroupSchema = AwsSchema<{
  Key: sdk.DeleteLogGroupRequest;
  CreateParams: sdk.CreateLogGroupRequest & {
    retentionInDays?: LogGroupRetentionInDays;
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
   * The number of days that the log group keeps its events. Without it, the
   * events never expire.
   */
  retentionInDays: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist([
      1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827,
      2192, 2557, 2922, 3288, 3653,
    ] satisfies LogGroupRetentionInDays[]),
  },
} as const);

export const LambdaLogGroup = lambdaLogGroupSchema
  .defineOperations({
    create: async (params) => {
      await sendCreate(
        () =>
          cloudWatchLogsClient().send(new sdk.CreateLogGroupCommand(params)),
        errors.CreateLogGroup,
      );
      if (params.retentionInDays === undefined) return;
      try {
        await setRetention(params.logGroupName, params.retentionInDays);
      } catch (error) {
        // The log group exists, so the outcome is unknown, not failed.
        // Deploy then reads the log group and sets its retention.
        throw new ResourceCreationUnknownError(
          `The log group was created, but its retention policy was not set: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    },
    read: async (key) => {
      const logGroup = await describeLogGroup(key.logGroupName);
      if (!logGroup) {
        throw new ResourceNotFoundError("Log group was not found");
      }
      // The SDK types the retention as any number. Deploy checks the read
      // against the schema, which lists the values that AWS accepts.
      return {
        logGroupName: key.logGroupName,
        retentionInDays: logGroup.retentionInDays as
          LogGroupRetentionInDays | undefined,
      };
    },
    // Each param is set by its own API call, so only the calls for the
    // params in the patch are made.
    update: async (key, patch, params) => {
      const { logGroupName } = key;
      if ("retentionInDays" in patch) {
        const { retentionInDays } = params;
        if (retentionInDays === undefined) {
          await send(
            () =>
              cloudWatchLogsClient().send(
                new sdk.DeleteRetentionPolicyCommand({ logGroupName }),
              ),
            errors.DeleteRetentionPolicy,
          );
        } else {
          await setRetention(logGroupName, retentionInDays);
        }
      }
      if ("kmsKeyId" in patch) {
        const { kmsKeyId } = params;
        if (kmsKeyId) {
          await send(
            () =>
              cloudWatchLogsClient().send(
                new sdk.AssociateKmsKeyCommand({ logGroupName, kmsKeyId }),
              ),
            errors.AssociateKmsKey,
          );
        } else {
          await send(
            () =>
              cloudWatchLogsClient().send(
                new sdk.DisassociateKmsKeyCommand({ logGroupName }),
              ),
            errors.DisassociateKmsKey,
          );
        }
      }
      if ("tags" in patch) await setTags(logGroupName, params.tags ?? {});
    },
    delete: async (key) => {
      await send(
        () => cloudWatchLogsClient().send(new sdk.DeleteLogGroupCommand(key)),
        errors.DeleteLogGroup,
        { "not found": "return undefined" },
      );
    },
  })
  .requireDependencies<LambdaLogGroupDependencies>()
  .deriveParams(({ deps }) => ({
    logGroupName: `/aws/lambda/${deps.lambda.output.FunctionName}`,
  }));

async function describeLogGroup(
  logGroupName: string,
): Promise<sdk.LogGroup | undefined> {
  const { logGroups } = await send(
    () =>
      cloudWatchLogsClient().send(
        new sdk.DescribeLogGroupsCommand({ logGroupNamePrefix: logGroupName }),
      ),
    errors.DescribeLogGroups,
  );
  return logGroups?.find((group) => group.logGroupName === logGroupName);
}

const setRetention = (
  logGroupName: string,
  retentionInDays: LogGroupRetentionInDays,
) =>
  send(
    () =>
      cloudWatchLogsClient().send(
        new sdk.PutRetentionPolicyCommand({ logGroupName, retentionInDays }),
      ),
    errors.PutRetentionPolicy,
  );

/** Makes the log group's tags equal to `tags`. */
async function setTags(
  logGroupName: string,
  tags: Record<string, string>,
): Promise<void> {
  const logGroup = await describeLogGroup(logGroupName);
  if (!logGroup) throw new ResourceNotFoundError("Log group was not found");
  // `arn` ends in ":*", which the tagging calls do not accept.
  const resourceArn = logGroup.logGroupArn ?? logGroup.arn!.replace(/:\*$/, "");
  const current = await send(
    () =>
      cloudWatchLogsClient().send(
        new sdk.ListTagsForResourceCommand({ resourceArn }),
      ),
    errors.ListTagsForResource,
  );
  const removed = Object.keys(current.tags ?? {}).filter(
    (name) => !(name in tags),
  );
  if (removed.length > 0) {
    await send(
      () =>
        cloudWatchLogsClient().send(
          new sdk.UntagResourceCommand({ resourceArn, tagKeys: removed }),
        ),
      errors.UntagResource,
    );
  }
  if (Object.keys(tags).length > 0) {
    await send(
      () =>
        cloudWatchLogsClient().send(
          new sdk.TagResourceCommand({ resourceArn, tags }),
        ),
      errors.TagResource,
    );
  }
}

export type LambdaLogGroupInstance = InstanceType<typeof LambdaLogGroup>;
