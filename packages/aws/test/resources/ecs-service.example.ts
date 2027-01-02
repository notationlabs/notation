import { ECSTaskDefinition } from "src/resources/ecs";
import { useCluster, useConnections } from "../ecs";

const cluster = useCluster();
const connections = useConnections();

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
        {
          name: "web",
          image: "public.ecr.aws/docker/library/busybox:stable",
          portMappings: [{ name: "web", containerPort: 80 }],
          mountPoints: [{ sourceVolume: "data", containerPath: "/data" }],
        },
      ],
      Volumes: [{ name: "data", configuredAtLaunch: true }],
    },
  });
}

export const writeOnly = [
  "ServiceConnectConfiguration",
  "VolumeConfigurations",
  "VpcLatticeConfigurations",
  "Monitoring",
] as const;

export function example(prefix: string) {
  const first = taskDefinition("first", prefix);
  const second = taskDefinition("second", prefix);
  const { ClusterArn, Subnets } = cluster();
  const { NamespaceArn, TargetGroupArn, RoleArn } = connections();
  const settings = (
    logLevel: "debug" | "info",
    sizeInGiB: number,
    metricNames: string[],
  ) => ({
    ServiceConnectConfiguration: {
      enabled: true,
      namespace: NamespaceArn,
      services: [
        {
          portName: "web",
          discoveryName: prefix,
          clientAliases: [{ port: 80, dnsName: prefix }],
        },
      ],
      logConfiguration: {
        logDriver: "awslogs" as const,
        options: {
          "awslogs-group": prefix,
          "awslogs-region": process.env.AWS_REGION,
          "awslogs-stream-prefix": "proxy",
        },
      },
      containerConfigurations: [{ logLevel }],
    },
    VolumeConfigurations: [
      { name: "data", managedEBSVolume: { roleArn: RoleArn, sizeInGiB } },
    ],
    VpcLatticeConfigurations: [
      { roleArn: RoleArn, targetGroupArn: TargetGroupArn, portName: "web" },
    ],
    Monitoring: {
      metricConfigurations: [{ metricNames, resolutionSeconds: 60 }],
    },
  });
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
    writeOnly: [...writeOnly],
    config: {
      ...service,
      ...settings("debug", 1, ["CPUUtilization"]),
      TaskDefinition: first.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(150, 50, true),
      EnableECSManagedTags: true,
      PropagateTags: "SERVICE" as const,
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...service,
      ...settings("info", 2, ["CPUUtilization", "MemoryUtilization"]),
      TaskDefinition: second.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(200, 100, false),
      Tags: { Name: prefix },
    },
    drift: {
      ...service,
      ...settings("info", 2, ["CPUUtilization", "MemoryUtilization"]),
      TaskDefinition: first.outputRef("TaskDefinitionArn"),
      DeploymentConfiguration: deployments(175, 25, true),
      EnableECSManagedTags: true,
      Tags: { Name: prefix, added: "outside" },
    },
  };
}
