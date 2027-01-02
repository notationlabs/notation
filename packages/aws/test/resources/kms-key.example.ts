import { getAwsAccountId } from "src/resources/context";

const account = await getAwsAccountId();

const policy = (Sid: string) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid,
        Effect: "Allow",
        Principal: { AWS: `arn:aws:iam::${account}:root` },
        Action: "kms:*",
        Resource: "*",
      },
    ],
  });

/** Each run leaves two keys that AWS deletes after 30 days. They are free by then. */
export function example(prefix: string) {
  return {
    config: {
      Description: prefix,
      Policy: policy("one"),
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      Description: `${prefix} changed`,
      Policy: policy("two"),
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      Description: `${prefix} drifted`,
      Policy: policy("three"),
      Tags: { Name: prefix, added: "outside" },
    },
  };
}
