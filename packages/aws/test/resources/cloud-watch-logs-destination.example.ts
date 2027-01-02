import { IAMRole, IAMRolePolicy } from "src/resources/iam";
import { Bucket } from "src/resources/s3";
import { TestDeliveryStream } from "../firehose";

const trustPolicy = (Service: string) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Principal: { Service }, Action: "sts:AssumeRole" },
    ],
  });

const arnOf = (role: InstanceType<typeof IAMRole>) =>
  role.outputRef("Arn").map((arn) => arn!);

/**
 * Uses Firehose, because a Kinesis stream costs money. CloudWatch Logs sends it
 * a test message. The role of the stream has no permissions, so the message never
 * reaches the bucket.
 */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const role = (name: string, Service: string) =>
    new IAMRole(name, {
      config: {
        RoleName: `${prefix}-${name}`,
        AssumeRolePolicyDocument: trustPolicy(Service),
      },
    });
  const streamRole = role("stream", "firehose.amazonaws.com");
  const stream = new TestDeliveryStream("stream", {
    config: {
      Name: prefix,
      BucketArn: bucket.outputRef("BucketArn"),
      RoleArn: arnOf(streamRole),
    },
  });
  // Deploy makes the destination right after these, when they don't work yet.
  const sender = (name: string) => {
    const sending = role(name, "logs.amazonaws.com");
    const policy = new IAMRolePolicy(`${name}-policy`, {
      config: {
        RoleName: sending.outputRef("RoleName"),
        PolicyName: "send",
        PolicyDocument: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: "firehose:PutRecord*",
              Resource: stream.outputRef("Arn"),
            },
          ],
        },
      },
    });
    return { role: sending, policy };
  };
  const one = sender("one");
  const two = sender("two");
  const config = (
    from: typeof one,
    Action: string,
    Tags: Record<string, string>,
  ) => ({
    DestinationName: prefix,
    TargetArn: stream.outputRef("Arn"),
    RoleArn: arnOf(from.role),
    AccessPolicy: {
      Version: "2012-10-17" as const,
      Statement: [
        {
          Effect: "Allow" as const,
          // The account of the test itself.
          Principal: {
            AWS: stream.outputRef("Arn").map((arn) => arn.split(":")[4]!),
          },
          Action: [Action],
          Resource: stream
            .outputRef("Arn")
            .map((arn) =>
              arn
                .replace(":firehose:", ":logs:")
                .replace(/:deliverystream\/.*/, `:destination:${prefix}`),
            ),
        },
      ],
    },
    Tags: { run: prefix, ...Tags },
  });
  return {
    dependencies: {
      bucket,
      streamRole,
      stream,
      oneRole: one.role,
      onePolicy: one.policy,
      twoRole: two.role,
      twoPolicy: two.policy,
    },
    config: config(one, "logs:PutSubscriptionFilter", { stage: "one" }),
    changed: config(two, "logs:PutSubscriptionFilter", {}),
    drift: config(one, "logs:*", { added: "outside" }),
  };
}
