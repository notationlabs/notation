# Amazon ECS

Amazon ECS runs containers. A task definition describes the containers that run together, and a service keeps a number of tasks running from it. A cluster groups the services.

| Class | Manages |
| :--- | :--- |
| [`ECSTaskDefinition`](#task-definition) | A revision of a task definition |
| [`ECSService`](#service) | The tasks that run in a cluster, and how ECS deploys them |

Notation doesn't manage the cluster. Create it first, such as with `aws ecs create-cluster --cluster-name shop`.

ECS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ecs")
```

Import the classes from the path of the service, `@notation/aws/resources/ecs`. This service runs two web servers on Fargate:

```ts [infra/web.ts]
import { ECSService, ECSTaskDefinition } from "@notation/aws/resources/ecs";

export const webTask = new ECSTaskDefinition("web:task", {
  config: {
    Family: "shop-web",
    RequiresCompatibilities: ["FARGATE"],
    NetworkMode: "awsvpc",
    Cpu: "256",
    Memory: "512",
    ContainerDefinitions: [
      {
        name: "web",
        image: "public.ecr.aws/nginx/nginx:1.29",
        portMappings: [{ containerPort: 80 }],
      },
    ],
  },
});

export const web = new ECSService("web", {
  config: {
    ClusterArn: "arn:aws:ecs:eu-west-1:123456789012:cluster/shop",
    ServiceName: "web",
    TaskDefinition: webTask.outputRef("TaskDefinitionArn"),
    LaunchType: "FARGATE",
    DesiredCount: 2,
    NetworkConfiguration: {
      awsvpcConfiguration: {
        subnets: ["subnet-0123456789abcdef0"],
        securityGroups: ["sg-0123456789abcdef0"],
        assignPublicIp: "ENABLED",
      },
    },
  },
});
```

## Task definition

ECS can't change a revision, except for its tags. When you change anything else, deploy deletes the old revision, registers a new one, and then moves the service to it. **Tasks that run from the old revision keep running until the service replaces them.** If ECS refuses the new revision, the service stays on the old one, and the next deploy tries again.

ECS can't start a new service from a deleted revision, and it isn't known whether a service can roll back to one. To keep the old revision, declare the new one with another ID, and remove the old one later.

### Environment variables and log options

Environment variables and log options can contain secrets, and Notation would store them in its [state](../../core/state.md) as text. So `ECSTaskDefinition` refuses these members:

| Member | What to use instead |
| :--- | :--- |
| `environment` of a container | `secrets`, which takes the ARN of a value in Secrets Manager or SSM Parameter Store, or `environmentFiles`, which takes the ARN of a file in S3 |
| `logConfiguration.options` of a container | `logConfiguration.secretOptions`, if the log driver accepts the option there |
| `dockerVolumeConfiguration.driverOpts` of a volume | Another kind of volume, such as `efsVolumeConfiguration` |

**The `awslogs` driver can't send logs to CloudWatch without `options`**, because they name the log group.

Don't put a secret in another field, such as `command`, `dockerLabels` or the `options` of `firelensConfiguration`. State contains them as text.

### Revisions changed outside Notation

Deploy only checks that the revision exists, and compares its tags. It doesn't notice that someone deregistered the revision.

If someone deletes the revision, deploy registers it again while ECS reports it as `DELETE_IN_PROGRESS`. Once ECS has removed the revision completely, it answers with a general error, and deploy and destroy fail with `Unable to describe task definition`.

## Service

Deploy waits until ECS accepts a change, but not until the new tasks run. Check the events of the service in ECS if they don't start.

- **Set every member of an object that you use**, such as `DeploymentConfiguration`, `NetworkConfiguration` or an entry of `CapacityProviderStrategy`. ECS returns its defaults for the members that you leave out, and every deploy then shows a change. That update doesn't start new tasks.
- **Set a member to the value that you want instead of removing it.** ECS keeps the old value of a member of `DeploymentConfiguration` that a request leaves out.
- **Leave out `DesiredCount` from the start if Application Auto Scaling sets it.** Otherwise each deploy sets the number in your code again.
- **Use the `ECS` deployment controller, which is the default.** With `CODE_DEPLOY` or `EXTERNAL`, other tools change the service, and deploy would try to undo that.

This `DeploymentConfiguration` has every member that ECS returns for a rolling update:

```ts [infra/web.ts]
DeploymentConfiguration: {
  strategy: "ROLLING",
  maximumPercent: 200,
  minimumHealthyPercent: 100,
  bakeTimeInMinutes: 0,
  deploymentCircuitBreaker: {
    enable: true,
    rollback: true,
    resetOnHealthyTask: true,
    thresholdConfiguration: { type: "BOUNDED_PERCENT", value: 50 },
  },
},
```

Deploy fails if an active service of the cluster already has the name. The ARN of a service contains only the names of the cluster and the service. So if someone deletes the service and creates another one with the same name, deploy takes the new one for its own.

### What deploy doesn't manage

`ECSService` has no parameter for Service Connect, EBS volumes configured at launch, VPC Lattice, gateway connectors or the resolution of metrics. ECS doesn't return them as settings of the service, and the log options of Service Connect can contain secrets. An update leaves them as they are.

The `hookDetails` of a lifecycle hook are stored in state as text, so don't put a secret in them.

### Delete or replace a service

**Destroy stops all tasks of the service, and the data in their local storage is lost.** Deploy doesn't scale the service down first. It waits until the tasks are stopping.

A change of `ClusterArn`, `ServiceName`, `LaunchType`, `SchedulingStrategy` or `Role` replaces the service. Deploy refuses it, unless you [approve the loss](../../core/reconciliation.md#loss-protection). The service is then down until the new tasks run.

## Reference

### `ECSTaskDefinition`

The members of an object keep the names that ECS gives them, such as `portMappings`.

| Parameter | Description |
| :--- | :--- |
| `Family` | Required. The name that the revisions share |
| `ContainerDefinitions` | Required. Up to 10 containers |
| `RequiresCompatibilities` | `"FARGATE"`, `"EC2"`, `"EXTERNAL"` or `"MANAGED_INSTANCES"`, in a list |
| `NetworkMode` | `"awsvpc"`, `"bridge"`, `"host"` or `"none"`. Fargate needs `"awsvpc"` |
| `Cpu`, `Memory` | Strings, such as `"256"` and `"512"`. Fargate supports only some combinations |
| `TaskRoleArn` | The IAM role that the containers use |
| `ExecutionRoleArn` | The IAM role with which ECS pulls images and reads `secrets` |
| `Volumes`, `EphemeralStorage` | The storage of the task |
| `RuntimePlatform` | The operating system and the CPU architecture |
| `PlacementConstraints`, `PidMode`, `IpcMode`, `ProxyConfiguration`, `InferenceAccelerators`, `EnableFaultInjection`, `TrustedExecutionConfiguration` | Passed to ECS as they are |
| `Tags` | The tags as an object. Deploy removes a tag that isn't in your code |

The output is `TaskDefinitionArn`.

Deploy needs the permissions `RegisterTaskDefinition`, `DescribeTaskDefinition`, `DeregisterTaskDefinition`, `DeleteTaskDefinitions`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the roles.

### `ECSService`

| Parameter | Description |
| :--- | :--- |
| `ClusterArn` | Required. The full ARN of the cluster, not its name |
| `ServiceName` | Required. Unique in the cluster |
| `TaskDefinition` | The full ARN of a revision |
| `DesiredCount` | The number of tasks. Leave it out with `"DAEMON"` |
| `LaunchType` or `CapacityProviderStrategy` | Where the tasks run. Without them, ECS uses the default of the cluster |
| `PlatformVersion` | The version of Fargate |
| `NetworkConfiguration` | The subnets and security groups. Required for `"awsvpc"` |
| `LoadBalancers`, `ServiceRegistries` | Where ECS registers the tasks |
| `HealthCheckGracePeriodSeconds` | How long ECS ignores failed health checks of a new task |
| `SchedulingStrategy` | `"REPLICA"`, or `"DAEMON"` for a task on each container instance |
| `DeploymentConfiguration`, `DeploymentController` | How ECS replaces tasks |
| `AvailabilityZoneRebalancing` | `"ENABLED"` or `"DISABLED"` |
| `PlacementConstraints`, `PlacementStrategy` | On which container instances the tasks run |
| `EnableExecuteCommand` | Allows `aws ecs execute-command` |
| `EnableECSManagedTags`, `PropagateTags` | The tags of the tasks |
| `Role` | The IAM role with which ECS calls a load balancer. Deploy can't detect a change outside Notation |
| `Tags` | The tags as an object. Deploy removes a tag that isn't in your code |

These can't be removed once they are set, only changed: `TaskDefinition`, `DesiredCount`, `CapacityProviderStrategy`, `PlatformVersion`, `NetworkConfiguration`, `DeploymentConfiguration`, `DeploymentController`, `AvailabilityZoneRebalancing` and `PlacementStrategy`.

The output is `ServiceArn`.

Deploy needs the permissions `CreateService`, `DescribeServices`, `UpdateService`, `DeleteService`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the roles.
