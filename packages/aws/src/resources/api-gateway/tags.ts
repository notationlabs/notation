import * as v from "valibot";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import { removedKeys } from "./changes";

/** The tags that API Gateway accepts on an API or a stage. */
export const tagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(128),
      v.regex(/^(?!aws:)/i, "Expected a tag key that doesn't start with aws:"),
    ),
    v.pipe(v.string(), v.maxLength(256)),
  ),
  v.maxEntries(50, "Expected at most 50 tags"),
);

/**
 * Makes the tags of the API or stage at `ResourceArn` equal to `desired`.
 * `current` is the tags that the API or stage has now.
 */
export async function setTags(
  ResourceArn: string,
  current: Record<string, string> | undefined,
  desired: Record<string, string>,
): Promise<void> {
  const apiGatewayV2 = apiGatewayV2Client();
  // TagResource keeps the keys that it isn't given, so the removed keys are
  // untagged. That comes first, as TagResource refuses a resulting set of
  // more than 50 tags.
  const TagKeys = removedKeys(current, desired);
  if (TagKeys.length > 0) {
    await apiGatewayV2.untagResource({ ResourceArn, TagKeys });
  }
  if (Object.keys(desired).length > 0) {
    await apiGatewayV2.tagResource({ ResourceArn, Tags: desired });
  }
}
