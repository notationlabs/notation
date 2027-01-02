import { LambdaIamRole } from "src/resources/lambda";

export function example(prefix: string) {
  // ECS needs a role to send logs and to read secrets. No task starts, so
  // nothing ever assumes this one.
  const role = new LambdaIamRole("role");
  const config = (Tags: Record<string, string>) => ({
    Family: prefix,
    RequiresCompatibilities: ["FARGATE" as const],
    NetworkMode: "awsvpc" as const,
    Cpu: "256",
    Memory: "512",
    ExecutionRoleArn: role.outputRef("Arn"),
    ContainerDefinitions: [
      {
        name: "web",
        image: "public.ecr.aws/docker/library/busybox:stable",
        command: ["sleep", "60"],
        environment: [
          { name: "STAGE", value: "production" },
          // A value that deploy only knows once the role exists.
          { name: "ROLE", value: role.outputRef("Arn") },
        ],
        secrets: [{ name: "API_KEY", valueFrom: `${prefix}-api-key` }],
        logConfiguration: {
          logDriver: "awslogs" as const,
          options: {
            "awslogs-group": `/ecs/${prefix}`,
            "awslogs-region": "eu-west-2",
            "awslogs-stream-prefix": "web",
          },
        },
      },
    ],
    Tags,
  });
  return {
    dependencies: { role },
    config: config({ Name: prefix, stage: "one" }),
    drift: config({ Name: prefix, added: "outside" }),
    changed: config({ Name: prefix }),
  };
}
