import { LambdaIamRole } from "src/resources/lambda";

const trustPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "ecs-tasks.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
};

/** No job runs, so the parameter that `secrets` names doesn't have to exist. */
export function example(prefix: string) {
  // No resource of this package makes a role that a task can assume.
  const role = new LambdaIamRole("role");
  role.deriveParams = async () => ({
    AssumeRolePolicyDocument: JSON.stringify(trustPolicy),
  });
  const fixed = {
    JobDefinitionName: `${prefix}-job`,
    Type: "container" as const,
    PlatformCapabilities: ["FARGATE" as const],
    ContainerProperties: {
      image: "public.ecr.aws/docker/library/busybox:stable",
      command: ["echo", "Ref::message"],
      executionRoleArn: role.outputRef("Arn"),
      secrets: [{ name: "API_KEY", valueFrom: `/${prefix}/api-key` }],
      logConfiguration: {
        logDriver: "awslogs" as const,
        options: { "awslogs-group": prefix },
      },
      resourceRequirements: [
        { type: "VCPU" as const, value: "0.25" },
        { type: "MEMORY" as const, value: "512" },
      ],
    },
    Parameters: { message: "hello" },
    RetryStrategy: {
      attempts: 2,
      evaluateOnExit: [{ onExitCode: "137", action: "RETRY" as const }],
    },
    Timeout: { attemptDurationSeconds: 60 },
    PropagateTags: true,
  };
  return {
    dependencies: { role },
    config: { ...fixed, Tags: { run: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { run: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { run: prefix, added: "outside" } },
  };
}
