import { LambdaIamRole } from "src/resources/lambda";
import { Queue } from "src/resources/sqs";

const trustPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "scheduler.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
};

/** The schedules are disabled and far away, so they never call the queue. */
export function example(prefix: string) {
  // No resource of this package makes a role that Scheduler can assume.
  const role = new LambdaIamRole("role");
  role.deriveParams = async () => ({
    AssumeRolePolicyDocument: JSON.stringify(trustPolicy),
  });
  const queue = new Queue("queue");
  const Target = {
    Arn: queue.outputRef("QueueArn"),
    RoleArn: role.outputRef("Arn"),
  };
  const config = {
    GroupName: "default",
    Name: `${prefix}-schedule`,
    ScheduleExpression: "cron(0 9 1 1 ? 2090)",
    ScheduleExpressionTimezone: "Europe/London",
    StartDate: new Date("2089-01-01T00:00:00.500Z"),
    EndDate: new Date("2091-01-01T00:00:00Z"),
    Description: "created",
    State: "DISABLED" as const,
    FlexibleTimeWindow: { Mode: "OFF" as const },
    Target,
  };
  return {
    dependencies: { role, queue },
    config,
    // Leaves out the time zone, the dates and the description.
    changed: {
      GroupName: config.GroupName,
      Name: config.Name,
      ScheduleExpression: "at(2090-01-01T09:00:00)",
      State: config.State,
      FlexibleTimeWindow: {
        Mode: "FLEXIBLE" as const,
        MaximumWindowInMinutes: 15,
      },
      Target: {
        ...Target,
        Input: '{ "job": "digest" }',
        RetryPolicy: { MaximumRetryAttempts: 3 },
      },
    },
    drift: { ...config, Description: "drifted" },
  };
}
