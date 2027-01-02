import { IAMRole, IAMRolePolicy } from "src/resources/iam";
import { Queue } from "src/resources/sqs";

/** Nothing sends a message to the source, so the pipe never calls the target. */
export function example(prefix: string) {
  const role = new IAMRole("role", {
    config: {
      RoleName: `${prefix}-pipe`,
      AssumeRolePolicyDocument: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "pipes.amazonaws.com" },
            Action: "sts:AssumeRole",
          },
        ],
      }),
    },
  });
  const source = new Queue("source");
  const target = new Queue("target");
  const permissions = new IAMRolePolicy("permissions", {
    config: {
      RoleName: role.outputRef("RoleName"),
      PolicyName: "queues",
      PolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: "sqs:*",
            Resource: `arn:aws:sqs:*:*:${prefix}*`,
          },
        ],
      },
    },
  });
  const config = {
    Name: `${prefix}-pipe`,
    Description: "created",
    DesiredState: "STOPPED" as const,
    Source: source.outputRef("QueueArn"),
    SourceParameters: {
      FilterCriteria: {
        Filters: [{ Pattern: '{ "body": { "kind": ["order"] } }' }],
      },
      SqsQueueParameters: { BatchSize: 5, MaximumBatchingWindowInSeconds: 10 },
    },
    Target: target.outputRef("QueueArn"),
    TargetParameters: {
      InputTemplate: '{ "order": <$.body.id> }',
      SqsQueueParameters: { MessageGroupId: "orders" },
    },
    RoleArn: role.outputRef("Arn").map((arn) => arn as string),
    Tags: { team: "shop", stage: "test" },
  };
  return {
    // Pipes reads the source as soon as the pipe exists.
    dependencies: { permissions },
    config,
    drift: { ...config, Description: "drifted" },
    // Starts the pipe. Leaves out the description, the filter, the window, the
    // group, a tag and the state.
    changed: {
      Name: config.Name,
      Source: config.Source,
      SourceParameters: { SqsQueueParameters: { BatchSize: 2 } },
      Target: config.Target,
      TargetParameters: { InputTemplate: '{ "id": <$.messageId> }' },
      RoleArn: config.RoleArn,
      Tags: { team: "web" },
    },
    // Pipes can take two minutes for each change.
    timeout: 300,
  };
}
