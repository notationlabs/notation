import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import * as sdk from "@aws-sdk/client-cloudwatch-logs";
import { errors } from "@notation/blueprints/aws/logs/log-group";
import { send, sendCreate } from "src/api/send";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { AwsSchema } from "src/resources/utils/types";
import { LambdaFunctionInstance } from "../lambda";

export type LambdaLogGroupSchema = AwsSchema<{
  Key: sdk.DeleteLogGroupRequest;
  CreateParams: sdk.CreateLogGroupRequest & sdk.PutRetentionPolicyRequest;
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
  retentionInDays: {
    propertyType: "param",
    presence: "required",
    value: v.number(),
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
      // A log group whose events never expire has no retention. It is read
      // as 0, which AWS does not accept as a retention, so drift detection
      // sees the difference and sets the retention policy.
      return {
        logGroupName: key.logGroupName,
        retentionInDays: logGroup.retentionInDays ?? 0,
      };
    },
    // Each param is set by its own API call, so only the calls for the
    // params in the patch are made.
    update: async (key, patch, params) => {
      const { logGroupName } = key;
      if ("retentionInDays" in patch) {
        await setRetention(logGroupName, params.retentionInDays);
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
        { "not found": { value: undefined } },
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

const setRetention = (logGroupName: string, retentionInDays: number) =>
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
