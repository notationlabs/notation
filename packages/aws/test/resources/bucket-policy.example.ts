import { text } from "@notation/resource";
import { Bucket } from "src/resources/s3";

export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const policy = (...actions: string[]) => ({
    Bucket: bucket.outputRef("Bucket"),
    Policy: {
      Version: "2012-10-17" as const,
      Statement: [
        {
          Sid: "RequireTls",
          Effect: "Deny" as const,
          Principal: "*" as const,
          Action: actions,
          Resource: [
            bucket.outputRef("BucketArn"),
            text`${bucket.outputRef("BucketArn")}/*`,
          ],
          Condition: { Bool: { "aws:SecureTransport": "false" } },
        },
      ],
    },
  });
  // No `drift`: update refuses a policy that the last deploy didn't write.
  return {
    dependencies: { bucket },
    // One action in a list, which S3 can return as a string.
    config: policy("s3:GetObject"),
    changed: policy("s3:PutObject", "s3:GetObject"),
  };
}
