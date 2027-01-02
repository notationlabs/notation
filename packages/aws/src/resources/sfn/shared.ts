import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { DescribeStateMachineOutput } from "@notation/blueprints-aws-sfn";
import { ResourceNotFoundError } from "@notation/resource";
import { awsPartition } from "@notation/utils";
import { region } from "src/resources/config";
import { getAwsAccountId } from "src/resources/context";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { stepFunctionsClient } from "./client";

/** AWS allows more symbols, but CloudWatch Logs only records these names. */
export const nameValue = v.pipe(
  v.string(),
  v.regex(
    /^[A-Za-z0-9_-]{1,80}$/,
    "Expected 1 to 80 letters, digits, hyphens and underscores",
  ),
);

export type EncryptionConfiguration = v.InferOutput<
  typeof encryptionConfigurationValue
>;

// A read returns the full ARN of the key and the reuse period, so config has
// to hold both. Another form of the key would differ from every read.
export const encryptionConfigurationValue = v.variant("type", [
  v.strictObject({ type: v.literal("AWS_OWNED_KEY") }),
  v.strictObject({
    type: v.literal("CUSTOMER_MANAGED_KMS_KEY"),
    kmsKeyId: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:kms:[^:]+:\d{12}:key\/.+$/,
        "Expected the ARN of a KMS key, not its ID or an alias",
      ),
    ),
    kmsDataKeyReusePeriodSeconds: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(60),
      v.maxValue(900),
    ),
  }),
]);

/** The name decides the ARN, because it is unique in the account and region. */
export async function arnOf(
  kind: "stateMachine" | "activity",
  name: string,
): Promise<string> {
  const home = region();
  return `arn:${awsPartition(home)}:states:${home}:${await getAwsAccountId()}:${kind}:${name}`;
}

/** Returns undefined if `read` throws `ResourceNotFoundError`. */
export async function unlessMissing<T>(
  read: Promise<T>,
): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

/**
 * Reads a state machine, or a version of one by its ARN. The metadata alone
 * needs no permission to decrypt the definition.
 */
export async function getStateMachine(
  stateMachineArn: string,
  includedData: "ALL_DATA" | "METADATA_ONLY" = "METADATA_ONLY",
): Promise<DescribeStateMachineOutput> {
  const stepFunctions = stepFunctionsClient();
  try {
    return await stepFunctions.describeStateMachine({
      stateMachineArn,
      includedData,
    });
  } catch (error) {
    const known = matchError(error, stepFunctions.describeStateMachine);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(`${stateMachineArn} was not found`, {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** Returns the tags of a state machine or an activity, without those of AWS. */
export async function readTags(resourceArn: string): Promise<Tags> {
  const stepFunctions = stepFunctionsClient();
  try {
    const { tags } = await stepFunctions.listTagsForResource({ resourceArn });
    return tagsOfList(tags, "key", "value");
  } catch (error) {
    const known = matchError(error, stepFunctions.listTagsForResource);
    throw mapToStandardError(error, { known });
  }
}

/** Makes the tags of a state machine or an activity equal to `wanted`. */
export async function writeTags(
  resourceArn: string,
  wanted: Tags,
): Promise<void> {
  const current = await readTags(resourceArn);
  const stepFunctions = stepFunctionsClient();
  try {
    await replaceTags(current, wanted, {
      untag: (tagKeys) => stepFunctions.untagResource({ resourceArn, tagKeys }),
      tag: (tags) =>
        stepFunctions.tagResource({
          resourceArn,
          tags: tagList(tags, "key", "value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
