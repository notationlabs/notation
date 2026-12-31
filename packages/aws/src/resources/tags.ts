import * as v from "valibot";

/** The tags of an SNS topic or an S3 bucket, whose rules are the same. */
export const tagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:)[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,128}$/iu,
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
);

export const toTagList = (tags: Record<string, string>) =>
  Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
