# Amazon ECS

Amazon Elastic Container Service (ECS) runs containers. A task definition describes the containers that run together, and a service keeps a number of tasks running from it. A cluster groups the services. Notation also manages the definition of a daemon, and the gateway that shares load balancers between services.

| Class                                                | Manages                                                    | Status       |
| :--------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`ECSCluster`](#cluster)                             | A group of services and tasks, with their shared defaults  | Tested       |
| [`ECSTaskDefinition`](#task-definition)              | A revision of a task definition                            | Tested       |
| [`ECSService`](#service)                             | The tasks that run in a cluster, and how ECS deploys them  | Tested       |
| [`ECSDaemonTaskDefinition`](#daemon-task-definition) | One revision of the containers that run as a daemon        | **Untested** |
| [`ECSGateway`](#gateway)                             | Shared load balancers for the services of several clusters | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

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

## Cluster

This cluster runs its tasks on Fargate unless a service says otherwise:

```ts [infra/cluster.ts]
import { ECSCluster } from "@notation/aws/resources/ecs";

export const shop = new ECSCluster("shop", {
  config: {
    ClusterName: "shop",
    CapacityProviders: ["FARGATE"],
    DefaultCapacityProviderStrategy: [
      { capacityProvider: "FARGATE", weight: 1, base: 0 },
    ],
    Settings: [{ name: "containerInsights", value: "enabled" }],
    Tags: { team: "shop" },
  },
});
```

**Always set `base` in each entry of the strategy**, such as `base: 0`. AWS returns `0` for an entry without it, so each deploy would show a change.

| Parameter                         | Description                                                                         |
| :-------------------------------- | :---------------------------------------------------------------------------------- |
| `ClusterName`                     | Required. Unique in the account and Region. A change replaces the cluster           |
| `CapacityProviders`               | The names of the capacity providers, such as `"FARGATE"`. By default none           |
| `DefaultCapacityProviderStrategy` | How tasks are divided between the capacity providers. By default none               |
| `Settings`                        | Turns Container Insights on or off. By default `"disabled"`                         |
| `Configuration`                   | Logs and encryption of ECS Exec, and encryption of managed storage                  |
| `ServiceConnectDefaults`          | The Cloud Map `namespace` that new services use. A change leaves existing services  |
| `Tags`                            | An object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code |

You can remove an optional parameter, and deploy then sets its default again.

**Deploy manages all capacity providers of the cluster.** It removes one that someone else added, and AWS refuses to remove one that a service still uses. If you name a `namespace` that doesn't exist, ECS creates it, and it stays after a destroy.

Deploy fails if an active cluster already has the name. It searches for the name just before it creates the cluster. If someone else creates the same cluster in between, AWS returns that cluster and deploy takes it for its own, so a later destroy deletes it.

AWS refuses to delete a cluster that still has services, tasks or container instances. Remove them first.

Deploy needs the permissions `CreateCluster`, `DescribeClusters`, `UpdateCluster`, `PutClusterCapacityProviders`, `DeleteCluster`, `TagResource` and `UntagResource` of `ecs`. ECS also tries to create its service-linked role with the cluster, and skips that if the role of the deploy lacks the permission.

## Task definition

ECS can't change a revision, except for its tags. When you change anything else, deploy deletes the old revision, registers a new one, and then moves the service to it. **Tasks that run from the old revision keep running until the service replaces them.** If ECS refuses the new revision, the service stays on the old one, and the next deploy tries again.

ECS can't start a new service from a deleted revision, and it isn't known whether a service can roll back to one. To keep the old revision, declare the new one with another ID, and remove the old one later.

### Environment variables, secrets and logs

Set environment variables with `environment`, and send the output of a container to CloudWatch with the `awslogs` driver. This container also gets the URL of a [queue](./sqs.md) and a password from Secrets Manager:

```ts [infra/web.ts]
import { ECSTaskDefinition } from "@notation/aws/resources/ecs";
import { orders } from "./orders";

export const webTask = new ECSTaskDefinition("web:task", {
  config: {
    Family: "shop-web",
    RequiresCompatibilities: ["FARGATE"],
    NetworkMode: "awsvpc",
    Cpu: "256",
    Memory: "512",
    ExecutionRoleArn: "arn:aws:iam::123456789012:role/shop-execution",
    ContainerDefinitions: [
      {
        name: "web",
        image: "123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop:1.4.0",
        environment: [
          { name: "STAGE", value: "production" },
          { name: "ORDERS_URL", value: orders.outputRef("QueueUrl") },
        ],
        secrets: [
          {
            name: "DB_PASSWORD",
            valueFrom:
              "arn:aws:secretsmanager:eu-west-1:123456789012:secret:shop-db-a1b2c3",
          },
        ],
        logConfiguration: {
          logDriver: "awslogs",
          options: {
            "awslogs-group": "/ecs/shop-web",
            "awslogs-region": "eu-west-1",
            "awslogs-stream-prefix": "web",
          },
        },
      },
    ],
  },
});
```

ECS uses the role in `ExecutionRoleArn` to read the secret and to write the logs, so the role needs `secretsmanager:GetSecretValue`, or `ssm:GetParameters` for a parameter, and `logs:CreateLogStream` and `logs:PutLogEvents`. The log group must exist, unless you set `"awslogs-create-group": "true"` and allow `logs:CreateLogGroup`.

**Use `secrets` for a password or a token.** ECS then reads the value when it starts a task, so neither Notation nor the task definition contains it. For a log driver that needs a token, such as `splunk`, use `secretOptions` in the same way. A new value in Secrets Manager reaches only the tasks that start after it, and deploy doesn't notice it.

### How values are hidden

Everyone who can describe the task definition in AWS can read the values in `environment` and `options`. Notation doesn't show them or save them. Its [state](../../core/state.md), plans, events and errors contain a hash in place of each value:

```diff [notation plan]
- ContainerDefinitions.0.environment.0.value: "hidden:54c18ff26983e1dc7ceb98a7517624d7"
+ ContainerDefinitions.0.environment.0.value: "hidden:dd9a873cd7eede8ca2ecc2a7321b518b"
```

A changed value has another hash, so deploy registers a new revision. The names stay visible, and so do the values of the log options that can't contain a secret: `awslogs-group`, `awslogs-region`, `awslogs-stream-prefix`, `awslogs-create-group`, `awslogs-datetime-format`, `awslogs-multiline-pattern`, `mode` and `max-buffer-size`.

- **Someone who reads the state can guess a short value** and check the guess against its hash. This is another reason to keep passwords in `secrets`.
- **A [credential](../../core/secrets.md) isn't accepted as a value**, because each new version of it would replace the task definition.
- **The values must be set for each command**, `destroy` too, if your code reads them from variables such as `process.env.STAGE`.

Notation hides only `environment` and the log `options`. **Don't put a secret in another field**, such as `command`, `dockerLabels` or the `options` of `firelensConfiguration`, because the state contains them as text. The `driverOpts` of a Docker volume are refused, since they can contain a password. Use another kind of volume, such as `efsVolumeConfiguration`.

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

## Daemon task definition

A daemon runs one copy of its containers on each instance of ECS Managed Instances. This registers the definition of a log collector:

```ts [infra/collector.ts]
import { ECSDaemonTaskDefinition } from "@notation/aws/resources/ecs";

export const collector = new ECSDaemonTaskDefinition("collector", {
  config: {
    Family: "collector",
    Cpu: "256",
    Memory: "512",
    ExecutionRoleArn: "arn:aws:iam::123456789012:role/collector-execution",
    ContainerDefinitions: [
      {
        name: "collector",
        image: "public.ecr.aws/example/collector:1.4.0",
        essential: true,
        environment: [{ name: "INTERVAL_SECONDS", value: "30" }],
        secrets: [
          {
            name: "API_KEY",
            valueFrom:
              "arn:aws:secretsmanager:eu-west-2:123456789012:secret:collector",
          },
        ],
        logConfiguration: {
          logDriver: "awslogs",
          options: {
            "awslogs-group": "/ecs/collector",
            "awslogs-region": "eu-west-2",
            "awslogs-stream-prefix": "collector",
          },
        },
      },
    ],
  },
});
```

Notation hides the values of `environment` and of the log `options` [as it does for a task definition](#how-values-are-hidden). Don't put a secret in any other parameter, such as `command`.

AWS can't change a revision, so only `Tags` can change. For any other change, also of an environment variable, declare a new resource with another ID, move your daemon to it, then remove the old one. It can have the same `Family`, and AWS then gives it the next revision number.

Deploy can't see whether a revision differs from your code. Daemons that already use a deleted revision keep running. Notation doesn't manage the daemon itself yet.

Other parameters are `TaskRoleArn`, `Volumes`, `PidMode` and `IpcMode`. The output `DaemonTaskDefinitionArn` names the revision.

Deploy needs the permissions `RegisterDaemonTaskDefinition`, `DescribeDaemonTaskDefinition`, `DeleteDaemonTaskDefinition`, `ListTagsForResource`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the roles.

## Gateway

A gateway lets ECS create load balancers and share them between services:

```ts [infra/gateway.ts]
import { ECSGateway } from "@notation/aws/resources/ecs";

export const web = new ECSGateway("web", {
  config: {
    GatewayName: "web",
    InfrastructureRoleArn: "arn:aws:iam::123456789012:role/ecs-gateway",
    DeletionProtection: true,
    Configuration: {
      hostSharedAlb: { maxAlbCount: 10, httpDesync: "defensive" },
    },
  },
});
```

**You can't choose whether the gateway is public.** AWS sets `scheme`, `subnets`, `ipAddressType`, `port` and `protocol` only at creation, and deploy refuses them in the config. AWS then uses its defaults. Check the output `AccessType`, which is `PUBLIC` or `PRIVATE`, before you attach a service. If you need a private gateway, create it outside Notation.

**Deletion protection is on by default.** To destroy a gateway, first deploy it with `DeletionProtection: false`, and remove it from its clusters.

Set `maxAlbCount` and `httpDesync` as above. Without them AWS uses these same values, and a deploy can then show a change each time. `hostSharedAlb` also takes `webACLArn`, `accessLogs`, `testTrafficRules`, and `inboundSecurityGroup` in `networkConfiguration`. Everything in `Configuration` that your code leaves out goes back to its default on an update.

The name is unique in the account and Region. Deploy refuses a name that is taken, but can take over a gateway that someone else creates between its search and its create. `PropagateTags` is `"GATEWAY"` by default, which copies the tags to the load balancers, or `"NONE"`.

Deploy needs the permissions `CreateGateway`, `DescribeGateway`, `ListGateways`, `UpdateGateway`, `DeleteGateway`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the infrastructure role.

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
| `ExecutionRoleArn` | The IAM role with which ECS pulls images, reads `secrets` and writes logs |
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
