import { ECSTaskDefinition } from "src/resources/ecs";
import { useCluster } from "../ecs";

const cluster = useCluster();

// ECS returns every member, so a config that leaves one out changes each time.
const deployments = (
  maximumPercent: number,
  minimumHealthyPercent: number,
  rollback: boolean,
) => ({
  maximumPercent,
  minimumHealthyPercent,
  strategy: "ROLLING" as const,
  bakeTimeInMinutes: 0,
  deploymentCircuitBreaker: {
    enable: rollback,
    rollback,
    resetOnHealthyTask: true,
    thresholdConfiguration: { type: "BOUNDED_PERCENT" as const, value: 50 },
  },
});

/** A Fargate task that never starts, because the service wants no tasks. */
export function taskDefinition(id: string, prefix: string) {
  return new ECSTaskDefinition(id, {
    config: {
      Family: `${prefix}-${id}`,
      RequiresCompatibilities: ["FARGATE"],
      NetworkMode: "awsvpc",
      Cpu: "256",
      Memory: "512",
      ContainerDefinitions: [
        { name: "web", image: "public.ecr.aws/docker/library/busybox:stable" },
      ],
    },
  });
}

export function example(prefix: string) {
  const first = taskDefinition("first", prefix);
  const second = taskDefinition("second", prefix);
  const { ClusterArn, Subnets } = cluster();
  const service = {
    ClusterArn,
    ServiceName: prefix,
    LaunchType: "FARGATE" as const,
    DesiredCount: 0,
    NetworkConfiguration: {
      awsvpcConfiguration: {
        subnets: Subnets,
        securityGroups: [],
        assignPublicIp: "DISABLED" as const,
      },
    },
  };
  return {
    dependencies: { first, second },
    config: {
      ...service,
      TaskDefinition: first.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(150, 50, true),
      EnableECSManagedTags: true,
      PropagateTags: "SERVICE" as const,
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...service,
      TaskDefinition: second.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(200, 100, false),
      Tags: { Name: prefix },
    },
    drift: {
      ...service,
      TaskDefinition: first.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(175, 25, true),
      EnableECSManagedTags: true,
      Tags: { Name: prefix, added: "outside" },
    },
  };
}
