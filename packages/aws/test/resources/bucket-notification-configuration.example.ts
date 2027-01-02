import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";
import {
  LambdaFunction,
  LambdaIamRole,
  LambdaPermission,
} from "src/resources/lambda";
import { Bucket } from "src/resources/s3";
import { Topic } from "src/resources/sns";
import { Queue } from "src/resources/sqs";
import { TestEventPolicy } from "../event-policy";

/** Holds the code of the function. The test deletes it. */
export const directory = mkdtempSync(join(tmpdir(), "ne2e-events-"));

/** The bucket stays empty, so S3 never calls the function. */
export function example(prefix: string) {
  const filePath = join(directory, "index.mjs");
  writeFileSync(filePath, "export const handler = async () => {};\n");
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const queue = new Queue("queue");
  const topic = new Topic("topic");
  const policy = new TestEventPolicy("policy", {
    config: {
      QueueUrl: queue.outputRef("QueueUrl"),
      QueueArn: queue.outputRef("QueueArn"),
      TopicArn: topic.outputRef("TopicArn"),
      BucketArn: bucket.outputRef("BucketArn"),
    },
  });
  const role = new LambdaIamRole("role");
  const zipFile = new fs.Zip("code", { config: { sourceFilePath: filePath } });
  const lambda = new LambdaFunction("receiver", {
    config: { Runtime: "nodejs22.x", Handler: "index.handler" },
    dependencies: { role, zipFile },
  });
  const permission = new LambdaPermission("permission", {
    config: {
      Action: "lambda:InvokeFunction",
      Principal: "s3.amazonaws.com",
      SourceArn: bucket.outputRef("BucketArn"),
    },
    dependencies: { lambda },
  });
  const source = { Bucket: bucket.outputRef("Bucket") };
  // S3 returns the names as Prefix and Suffix.
  const filter = (prefix: string, suffix: string) => ({
    Key: {
      FilterRules: [
        { Name: "suffix" as const, Value: suffix },
        { Name: "prefix" as const, Value: prefix },
      ],
    },
  });
  const toFunction = {
    Id: "function",
    LambdaFunctionArn: lambda.outputRef("FunctionArn"),
    Events: ["s3:ObjectCreated:*" as const],
    Filter: filter("photos/", ".jpg"),
  };
  return {
    dependencies: { bucket, queue, topic, policy, role, lambda, permission },
    config: {
      ...source,
      QueueConfigurations: [
        {
          Id: "removed",
          QueueArn: queue.outputRef("QueueArn"),
          Events: [
            "s3:ObjectRemoved:DeleteMarkerCreated" as const,
            "s3:ObjectRemoved:Delete" as const,
          ],
        },
        {
          Id: "created",
          QueueArn: queue.outputRef("QueueArn"),
          Events: ["s3:ObjectCreated:*" as const],
          Filter: filter("my+files/", ".csv"),
        },
      ],
      LambdaFunctionConfigurations: [toFunction],
      EventBridgeConfiguration: {},
    },
    changed: {
      ...source,
      // The same as leaving them out, but the test also checks that they are gone.
      QueueConfigurations: null,
      EventBridgeConfiguration: null,
      LambdaFunctionConfigurations: [toFunction],
      TopicConfigurations: [
        {
          Id: "restored",
          TopicArn: topic.outputRef("TopicArn"),
          Events: ["s3:ObjectRestore:*" as const],
        },
      ],
    },
    drift: { ...source, EventBridgeConfiguration: {} },
  };
}
