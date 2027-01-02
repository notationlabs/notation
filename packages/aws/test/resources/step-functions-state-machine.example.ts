import { LambdaIamRole } from "src/resources/lambda";

const trustPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "states.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
};

/** Nothing starts the state machine, so it has no executions. */
export function example(prefix: string) {
  // No resource of this package makes a role that Step Functions can assume.
  const role = new LambdaIamRole("role");
  role.deriveParams = async () => ({
    AssumeRolePolicyDocument: JSON.stringify(trustPolicy),
  });
  const config = {
    Name: `${prefix}-orders`,
    Definition: {
      StartAt: "Received",
      States: { Received: { Type: "Pass", End: true } },
    },
    RoleArn: role.outputRef("Arn"),
    TracingConfiguration: { enabled: true },
    Tags: { run: prefix, stage: "one" },
  };
  return {
    dependencies: { role },
    config,
    // Leaves out the tracing and a tag, so that the update removes them.
    changed: {
      Name: config.Name,
      Definition: {
        Comment: "Waits before it ends",
        StartAt: "Wait",
        States: { Wait: { Type: "Wait", Seconds: 5, End: true } },
      },
      RoleArn: config.RoleArn,
      Tags: { run: prefix },
    },
    // New values, because deploy takes the ones of the first config for a read
    // that lags behind its update.
    drift: {
      Name: config.Name,
      Definition: {
        StartAt: "Changed outside",
        States: { "Changed outside": { Type: "Succeed" } },
      },
      RoleArn: config.RoleArn,
      Tags: { run: prefix, added: "outside" },
    },
  };
}
