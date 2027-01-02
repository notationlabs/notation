import { text } from "@notation/resource";
import { Bucket } from "src/resources/s3";
import { TestS3Object } from "../s3-object";

export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const pairs = new TestS3Object("pairs", {
    config: {
      Bucket: bucket.outputRef("Bucket"),
      Key: "pairs.json",
      Body: JSON.stringify({ data: [{ key: "/old", value: "/new" }] }),
    },
  });
  const fixed = {
    Name: prefix,
    ImportSource: {
      SourceType: "S3" as const,
      SourceARN: text`${bucket.outputRef("BucketArn")}/${pairs.outputRef("Key")}`,
    },
  };
  return {
    dependencies: { bucket, pairs },
    config: {
      ...fixed,
      Comment: "created",
      Tags: { stage: "one", empty: "" },
    },
    drift: {
      ...fixed,
      Comment: "drifted",
      Tags: { added: "outside" },
    },
    changed: {
      ...fixed,
      Comment: "changed",
      Tags: { stage: "two", owner: "web" },
    },
  };
}
