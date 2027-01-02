import { errorMetadata } from "@notation/blueprints-core";
import { ResourceOperationPendingError } from "@notation/resource";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { change, readOrMissing } from "src/resources/utils/calls";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";

/**
 * Reads the tags of a resource. AWS documents that the calls that read a
 * delivery, its source and its destination return the tags, but they don't.
 */
export async function readTags(
  name: string,
  resourceArn: string,
): Promise<Tags> {
  const { tags } = await readOrMissing(name, () =>
    cloudWatchLogsClient().listTagsForResource({ resourceArn }),
  );
  return tagsOfMap(tags);
}

/** Makes the tags of a resource equal to `wanted`. */
export const writeTags = (
  resourceArn: string,
  current: Tags,
  wanted: Tags = {},
): Promise<void> =>
  change(() =>
    replaceTags(current, wanted, {
      untag: (tagKeys) =>
        cloudWatchLogsClient().untagResource({ resourceArn, tagKeys }),
      tag: (tags) => cloudWatchLogsClient().tagResource({ resourceArn, tags }),
    }),
  );

// CloudWatch Logs calls the destination before it stores a subscription filter
// or a logical destination. It refuses them with one of these messages while a
// new permission or role doesn't apply yet, and also if the permission is
// missing.
const DESTINATION_MESSAGES = [
  "Could not execute the lambda function",
  "Could not deliver test message to specified",
];

/**
 * Returns a pending error if the destination refused the test, so that deploy
 * tries again. Returns undefined for any other error.
 */
export function destinationError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  if (
    !(error instanceof Error) ||
    errorMetadata(error)?.code !== "InvalidParameterException" ||
    !DESTINATION_MESSAGES.some((start) => error.message.startsWith(start))
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    `Waiting for the destination to accept CloudWatch Logs: ${error.message}`,
    {
      retryAfterMs: 2_000,
      cause: error,
      advice:
        "Check that the destination exists, and that a LambdaPermission or the role in RoleArn lets CloudWatch Logs use it.",
    },
  );
}
