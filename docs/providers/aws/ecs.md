# Amazon ECS

Amazon Elastic Container Service (ECS) runs containers. A task definition describes the containers that run together, and a service keeps a number of tasks running from it. A cluster groups the services. A capacity provider gives a cluster EC2 instances to run the tasks on. Notation also manages the task sets of a service that another tool deploys, the definition of a daemon, and the gateway that shares load balancers between services.

| Class                                                | Manages                                                    | Status       |
| :--------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`ECSCluster`](#cluster)                             | A group of services and tasks, with their shared defaults  | Tested       |
| [`ECSTaskDefinition`](#task-definition)              | A revision of a task definition                            | Tested       |
| [`ECSService`](#service)                             | The tasks that run in a cluster, and how ECS deploys them  | Tested       |
| [`ECSCapacityProvider`](#capacity-provider)          | The EC2 instances that run the tasks of a cluster          | **Untested** |
| [`ECSTaskSet`](#task-set)                            | A group of tasks in a service with external deployments    | **Untested** |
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

| Parameter                         | Description                                                                                                                                                  |
| :-------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ClusterName`                     | Required. Unique in the account and Region. Deploy refuses a change, unless you pass `--replace` and `--override-loss-protection` with the ID of the cluster |
| `CapacityProviders`               | The names of the capacity providers, such as `"FARGATE"`. By default none                                                                                    |
| `DefaultCapacityProviderStrategy` | How tasks are divided between the capacity providers. By default none                                                                                        |
| `Settings`                        | Turns Container Insights on or off. By default `"disabled"`                                                                                                  |
| `Configuration`                   | Logs and encryption of ECS Exec, and encryption of managed storage                                                                                           |
| `ServiceConnectDefaults`          | The Cloud Map `namespace` that new services use. A change leaves existing services                                                                           |
| `Tags`                            | An object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code                                                                          |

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

Everyone who can describe the task definition in AWS can read the values in `environment` and `options`. Notation doesn't show them or save them. Its [state](../../core/state.md#secret-values) contains a hash in place of each value, and a plan only says which one changed:

```text [notation plan]
ContainerDefinitions.0.environment.0.value: secret changed
```

A changed value has another hash, so deploy registers a new revision. The names stay visible, and so do the values of the log options that can't contain a secret: `awslogs-group`, `awslogs-region`, `awslogs-stream-prefix`, `awslogs-create-group`, `awslogs-datetime-format`, `awslogs-multiline-pattern`, `mode` and `max-buffer-size`.

- **Someone who reads the state can guess a short value** and check the guess against its hash. This is another reason to keep passwords in `secrets`.
- **A [credential](../../core/secrets.md) isn't accepted as a value**, because each new version of it would replace the task definition.

Notation hides only `environment` and the log `options`. **Don't put a secret in another field**, such as `command`, `dockerLabels` or the `options` of `firelensConfiguration`, because the state contains them as text. The `driverOpts` of a Docker volume are refused, since they can contain a password. Use another kind of volume, such as `efsVolumeConfiguration`.

### Revisions changed outside Notation

Deploy only checks that the revision exists, and compares its tags. It doesn't notice that someone deregistered the revision.

If someone deletes the revision, deploy registers it again while ECS reports it as `DELETE_IN_PROGRESS`. Once ECS has removed the revision completely, it answers with a general error, and deploy and destroy fail with `Unable to describe task definition`.

## Service

Deploy waits until ECS accepts a change, but not until the new tasks run. Check the events of the service in ECS if they don't start.

- **Set every member of an object that you use**, such as `DeploymentConfiguration`, `NetworkConfiguration` or an entry of `CapacityProviderStrategy`. ECS returns its defaults for the members that you leave out, and every deploy then shows a change. That update doesn't start new tasks.
- **Set a member to the value that you want instead of removing it.** ECS keeps the old value of a member of `DeploymentConfiguration` that a request leaves out.
- **Leave out `DesiredCount` from the start if Application Auto Scaling sets it.** Otherwise each deploy sets the number in your code again.
- **Use the `ECS` deployment controller, which is the default.** With `CODE_DEPLOY` or `EXTERNAL`, other tools change the service, and deploy would try to undo that. With `EXTERNAL`, the tasks belong to [task sets](#task-set).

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

### Service Connect, volumes, VPC Lattice and metrics

This service joins a Service Connect namespace, and gives each task an EBS volume:

```ts [infra/api.ts]
import { ECSService } from "@notation/aws/resources/ecs";
import { apiTask } from "./api-task";

export const api = new ECSService("api", {
  config: {
    ClusterArn: "arn:aws:ecs:eu-west-1:123456789012:cluster/shop",
    ServiceName: "api",
    TaskDefinition: apiTask.outputRef("TaskDefinitionArn"),
    LaunchType: "FARGATE",
    DesiredCount: 2,
    NetworkConfiguration: {
      awsvpcConfiguration: {
        subnets: ["subnet-0123456789abcdef0"],
        securityGroups: ["sg-0123456789abcdef0"],
        assignPublicIp: "DISABLED",
      },
    },
    ServiceConnectConfiguration: {
      enabled: true,
      namespace: "shop",
      services: [
        { portName: "http", clientAliases: [{ port: 80, dnsName: "api" }] },
      ],
      logConfiguration: {
        logDriver: "awslogs",
        options: {
          "awslogs-group": "/shop/service-connect",
          "awslogs-region": "eu-west-1",
          "awslogs-stream-prefix": "api",
        },
      },
    },
    VolumeConfigurations: [
      {
        name: "cache",
        managedEBSVolume: {
          roleArn: "arn:aws:iam::123456789012:role/ecs-infrastructure",
          sizeInGiB: 20,
          volumeType: "gp3",
        },
      },
    ],
    Monitoring: {
      metricConfigurations: [
        { metricNames: ["CPUUtilization"], resolutionSeconds: 20 },
      ],
    },
  },
});
```

`portName` is the `name` of an entry in `portMappings` of the task definition. The task definition must also have a volume with the same `name` and `configuredAtLaunch: true`. `VpcLatticeConfigurations` takes a list of entries with `roleArn`, `targetGroupArn` and `portName`.

ECS uses the role of a volume as soon as it creates the service, and refuses the service if the role can't yet do what it needs. The role needs the permissions in AWS's policy `AmazonECSInfrastructureRolePolicyForVolumes`. If you have just created the role, wait a few seconds and deploy again.

**ECS deletes an EBS volume with its task, and the data in it is lost.** A new deployment replaces every task, for example after a change of `TaskDefinition`, `VolumeConfigurations` or `ServiceConnectConfiguration`. So use these volumes only for data that you can lose.

**Deploy can't notice a change made outside Notation** to `ServiceConnectConfiguration`, `VolumeConfigurations`, `VpcLatticeConfigurations` or `Monitoring`, because ECS doesn't return them as settings of the service. Deploy sends the first three only when they change in your code, so that other updates don't replace tasks. To undo such a change, change the parameter in your code and deploy, then change it back.

You can't remove these parameters once they are set. Set `enabled: false` to turn off Service Connect, and `resolutionSeconds: 60` for the default metrics. It isn't known how ECS removes the last volume or the last VPC Lattice target group, so deploy refuses it. Create a service with another name instead.

If ECS refuses an update that adds `VolumeConfigurations` or `VpcLatticeConfigurations`, you can take the parameter out again. Deploy then asks ECS whether a deployment of the service has the setting. If one has it, or ECS lists no current deployment, deploy still refuses the removal. After a failed update that adds `ServiceConnectConfiguration` or `Monitoring`, use the values above instead of removing the parameter.

If you leave out `ServiceConnectConfiguration`, a new service can use the namespace in `ServiceConnectDefaults` of the cluster. ECS creates Cloud Map services in the namespace, and Notation doesn't manage them. Even a service that ECS refuses to create can leave one behind, and its alias stays taken until you delete it in Cloud Map.

**The log `options` of Service Connect can only be those of the `awslogs` driver**, which are `mode`, `max-buffer-size` and `awslogs-` followed by `group`, `region`, `stream-prefix`, `create-group`, `datetime-format` or `multiline-pattern`. Options of other drivers can be secrets, such as `splunk-token`, and [state](../../core/state.md) would contain them as text. Use `secretOptions` for these, which takes the ARN of a value in Secrets Manager or SSM Parameter Store.

### What deploy doesn't manage

`ECSService` has no parameter for gateway connectors, and it isn't known whether an update keeps them. If you add one outside Notation, check it after each update.

The `hookDetails` of a lifecycle hook and the header values of `testTrafficRules` are stored in state as text, so don't put a secret in them.

### Delete or replace a service

**Destroy stops all tasks of the service, and the data in their local storage and EBS volumes is lost.** Deploy doesn't scale the service down first. It waits until the tasks are stopping.

A change of `ClusterArn`, `ServiceName`, `LaunchType`, `SchedulingStrategy` or `Role` replaces the service. Deploy refuses it, unless you [approve the loss](../../core/reconciliation.md#loss-protection). The service is then down until the new tasks run.

## Capacity provider

Fargate runs tasks without servers of yours. To run them on EC2 instances instead, a cluster needs a capacity provider, which starts an instance when a task needs one. This capacity provider scales an Auto Scaling group:

```ts [infra/cluster.ts]
import { ECSCapacityProvider } from "@notation/aws/resources/ecs";

export const gpu = new ECSCapacityProvider("gpu", {
  config: {
    Name: "gpu",
    AutoScalingGroupProvider: {
      autoScalingGroupArn:
        "arn:aws:autoscaling:eu-west-1:123456789012:autoScalingGroup:1234abcd-12ab-34cd-56ef-1234567890ab:autoScalingGroupName/gpu",
      managedScaling: {
        status: "ENABLED",
        targetCapacity: 100,
        minimumScalingStepSize: 1,
        maximumScalingStepSize: 10,
        instanceWarmupPeriod: 300,
      },
      managedTerminationProtection: "DISABLED",
      managedDraining: "ENABLED",
    },
  },
});
```

Every cluster can use this capacity provider. Add its name to the `CapacityProviders` of the [cluster](#cluster), and to the `CapacityProviderStrategy` of a service.

With `ManagedInstancesProvider`, ECS starts and updates the EC2 instances itself, so you don't need an Auto Scaling group. Only the cluster in `Cluster` can use the provider:

```ts [infra/cluster.ts]
export const managed = new ECSCapacityProvider("managed", {
  config: {
    Name: "managed",
    Cluster: shop.outputRef("ClusterName"),
    ManagedInstancesProvider: {
      infrastructureRoleArn:
        "arn:aws:iam::123456789012:role/ecs-infrastructure",
      instanceLaunchTemplate: {
        ec2InstanceProfileArn:
          "arn:aws:iam::123456789012:instance-profile/ecsInstanceRole",
        networkConfiguration: {
          subnets: ["subnet-0123456789abcdef0"],
          securityGroups: ["sg-0123456789abcdef0"],
        },
      },
    },
  },
});
```

| Parameter                  | Description                                                                                                                              |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `Name`                     | Required, can't change. Up to 255 letters, digits, `-` and `_`, not starting with `aws`, `ecs` or `fargate`                              |
| `AutoScalingGroupProvider` | An Auto Scaling group. Set either this or `ManagedInstancesProvider`. `autoScalingGroupArn` can't change                                 |
| `ManagedInstancesProvider` | The instances that ECS manages. In `instanceLaunchTemplate`, `capacityOptionType`, `fipsEnabled` and `nitroEnclavesEnabled` can't change |
| `Cluster`                  | Can't change. Required with `ManagedInstancesProvider`, and not allowed with an Auto Scaling group                                       |
| `Tags`                     | The tags as an object. Deploy removes a tag that isn't in your code                                                                      |

The output is `CapacityProviderArn`. The members of both objects keep the names that ECS gives them.

- **Set a member to the value that you want instead of removing it.** AWS doesn't say what ECS does with a member that an update leaves out. So deploy refuses to remove one, and sends back the values that your code never had.
- **Deploy can't see whether a member that can't change differs from your code**, such as `capacityOptionType`.
- **It isn't known whether ECS adds a Managed Instances provider to the `CapacityProviders` of its cluster.** Deploy removes a provider that isn't in the code of an `ECSCluster`. If a plan shows that change, add the name to `CapacityProviders` before you deploy.

Deploy fails if a capacity provider already has the name. It waits until ECS has finished a change, and fails with the reason that ECS gives.

**Without its capacity provider, a service can't start more tasks.** So remove the provider from the strategies of all services and clusters before you destroy it. ECS refuses to delete a provider that is still in use. Destroying it doesn't delete the Auto Scaling group.

Deploy needs the permissions `CreateCapacityProvider`, `DescribeCapacityProviders`, `UpdateCapacityProvider`, `DeleteCapacityProvider`, `PutClusterCapacityProviders`, `TagResource` and `UntagResource` of `ecs`. A Managed Instances provider also needs `iam:PassRole` for its roles.

## Task set

ECS normally replaces the tasks of a service itself. With the deployment controller `EXTERNAL`, your own tool does that. The service then has several task sets, such as an old and a new version, and you decide which of them gets the traffic. This starts a version at its full size:

```ts [infra/web.ts]
import { ECSTaskSet } from "@notation/aws/resources/ecs";

export const green = new ECSTaskSet("web:green", {
  config: {
    ClusterArn: "arn:aws:ecs:eu-west-1:123456789012:cluster/shop",
    ServiceArn: "arn:aws:ecs:eu-west-1:123456789012:service/shop/web",
    TaskDefinition: webTask.outputRef("TaskDefinitionArn"),
    LaunchType: "FARGATE",
    NetworkConfiguration: {
      awsvpcConfiguration: {
        subnets: ["subnet-0123456789abcdef0"],
        securityGroups: ["sg-0123456789abcdef0"],
      },
    },
    Scale: { value: 100, unit: "PERCENT" }, // <- of the DesiredCount
  },
});
```

| Parameter                                  | Description                                                                     |
| :----------------------------------------- | :------------------------------------------------------------------------------ |
| `ClusterArn`, `ServiceArn`                 | Required. The service, which must have the deployment controller `EXTERNAL`     |
| `TaskDefinition`                           | Required. The full ARN of a revision                                            |
| `Scale`                                    | Required. The percentage of the service's `DesiredCount` that the task set runs |
| `LaunchType` or `CapacityProviderStrategy` | Where the tasks run                                                             |
| `PlatformVersion`                          | The version of Fargate                                                          |
| `NetworkConfiguration`                     | The subnets and security groups. Required for `"awsvpc"`                        |
| `LoadBalancers`, `ServiceRegistries`       | Where ECS registers the tasks                                                   |
| `ExternalId`                               | A name for the task set in your own tool                                        |
| `Tags`                                     | The tags as an object                                                           |

**Only `Scale` can change.** Deploy refuses any other change, and can't see one that was made outside your code. To deploy a new version, including one with a new revision of the task definition:

1. Declare a second task set with its own ID, and deploy.
2. Move the traffic to it in your load balancer or tool.
3. Set the old task set to `Scale: { value: 0, unit: "PERCENT" }` and deploy.
4. Remove the old task set and deploy again.

Deploy and destroy refuse to delete a task set that isn't scaled to 0, because that would stop tasks that serve traffic. They then wait until its tasks have stopped.

Deploy waits up to about 20 minutes until the tasks of a new task set run. If they don't start, deploy records the task set and fails. Look at the stopped tasks in ECS. After a change of `Scale`, deploy waits for the tasks too.

**If another tool also changes the scale, each deploy sets the value in your code again.** Notation doesn't choose the primary task set of the service, and has no parameter for the `advancedConfiguration` of a load balancer.

The output is `TaskSetArn`. Deploy needs the permissions `CreateTaskSet`, `DescribeTaskSets`, `UpdateTaskSet`, `DeleteTaskSet` and `TagResource` of `ecs`, and `iam:PassRole` for the roles of the task definition.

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
    Scheme: "internal",
    Subnets: ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"],
    IpAddressType: "ipv4",
    Configuration: {
      hostSharedAlb: {
        networkConfiguration: { inboundSecurityGroup: "sg-0123456789abcdef0" },
      },
    },
  },
});
```

**A gateway is public unless you set `Scheme: "internal"`.** The output `AccessType` is `PUBLIC` or `PRIVATE`.

| Parameter       | Description                                                                        |
| :-------------- | :--------------------------------------------------------------------------------- |
| `Scheme`        | `"internet-facing"`, which is the default, or `"internal"`                         |
| `Subnets`       | The IDs of the subnets. By default those of the default VPC                        |
| `IpAddressType` | `"dualstack"`, which is the default, `"ipv4"` or `"dualstack-without-public-ipv4"` |

AWS sets these three only at creation. Deploy refuses to change them, because it never replaces an untested resource. To change one, create a gateway with another ID and name, move your services to it, and then remove the old one. Deploy also can't notice if they differ from your code. The load balancers always use HTTPS on port 443, so there is no parameter for that.

**Deletion protection is on by default.** To destroy a gateway, first deploy it with `DeletionProtection: false`, and remove it from its clusters.

`hostSharedAlb` also takes `maxAlbCount`, which is `10` by default, `httpDesync`, which is `"defensive"` by default, `webACLArn`, `accessLogs` and `testTrafficRules`. Everything in `Configuration` that your code leaves out goes back to its default on an update. Deploy waits until AWS has updated the load balancers. If one of them fails, the error names it, and the next deploy tries again.

The name is unique in the account and Region. Deploy refuses a name that is taken, but can take over a gateway that someone else creates between its search and its create. `PropagateTags` is `"GATEWAY"` by default, which copies the tags to the load balancers, or `"NONE"`.

Deploy needs the permissions `CreateGateway`, `DescribeGateway`, `ListGateways`, `UpdateGateway`, `DeleteGateway`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the infrastructure role.

## Reference

### `ECSTaskDefinition`

The members of an object keep the names that ECS gives them, such as `portMappings`.

| Parameter                                                                                                                                            | Description                                                                   |
| :--------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `Family`                                                                                                                                             | Required. The name that the revisions share                                   |
| `ContainerDefinitions`                                                                                                                               | Required. Up to 10 containers                                                 |
| `RequiresCompatibilities`                                                                                                                            | `"FARGATE"`, `"EC2"`, `"EXTERNAL"` or `"MANAGED_INSTANCES"`, in a list        |
| `NetworkMode`                                                                                                                                        | `"awsvpc"`, `"bridge"`, `"host"` or `"none"`. Fargate needs `"awsvpc"`        |
| `Cpu`, `Memory`                                                                                                                                      | Strings, such as `"256"` and `"512"`. Fargate supports only some combinations |
| `TaskRoleArn`                                                                                                                                        | The IAM role that the containers use                                          |
| `ExecutionRoleArn`                                                                                                                                   | The IAM role with which ECS pulls images, reads `secrets` and writes logs     |
| `Volumes`, `EphemeralStorage`                                                                                                                        | The storage of the task                                                       |
| `RuntimePlatform`                                                                                                                                    | The operating system and the CPU architecture                                 |
| `PlacementConstraints`, `PidMode`, `IpcMode`, `ProxyConfiguration`, `InferenceAccelerators`, `EnableFaultInjection`, `TrustedExecutionConfiguration` | Passed to ECS as they are                                                     |
| `Tags`                                                                                                                                               | The tags as an object. Deploy removes a tag that isn't in your code           |

The output is `TaskDefinitionArn`.

Deploy needs the permissions `RegisterTaskDefinition`, `DescribeTaskDefinition`, `DeregisterTaskDefinition`, `DeleteTaskDefinitions`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the roles.

### `ECSService`

| Parameter                                         | Description                                                                                            |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------------- |
| `ClusterArn`                                      | Required. The full ARN of the cluster, not its name                                                    |
| `ServiceName`                                     | Required. Unique in the cluster                                                                        |
| `TaskDefinition`                                  | The full ARN of a revision                                                                             |
| `DesiredCount`                                    | The number of tasks. Leave it out with `"DAEMON"`                                                      |
| `LaunchType` or `CapacityProviderStrategy`        | Where the tasks run. Without them, ECS uses the default of the cluster                                 |
| `PlatformVersion`                                 | The version of Fargate                                                                                 |
| `NetworkConfiguration`                            | The subnets and security groups. Required for `"awsvpc"`                                               |
| `LoadBalancers`, `ServiceRegistries`              | Where ECS registers the tasks                                                                          |
| `HealthCheckGracePeriodSeconds`                   | How long ECS ignores failed health checks of a new task                                                |
| `SchedulingStrategy`                              | `"REPLICA"`, or `"DAEMON"` for a task on each container instance                                       |
| `DeploymentConfiguration`, `DeploymentController` | How ECS replaces tasks                                                                                 |
| `ServiceConnectConfiguration`                     | The [Service Connect](#service-connect-volumes-vpc-lattice-and-metrics) namespace, names, TLS and logs |
| `VolumeConfigurations`                            | The EBS volume of each task. Not for `"DAEMON"`                                                        |
| `VpcLatticeConfigurations`                        | The VPC Lattice target groups in which ECS registers the tasks                                         |
| `Monitoring`                                      | The resolution of the CPU and memory metrics, `20` or `60` seconds                                     |
| `AvailabilityZoneRebalancing`                     | `"ENABLED"` or `"DISABLED"`                                                                            |
| `PlacementConstraints`, `PlacementStrategy`       | On which container instances the tasks run                                                             |
| `EnableExecuteCommand`                            | Allows `aws ecs execute-command`                                                                       |
| `EnableECSManagedTags`, `PropagateTags`           | The tags of the tasks                                                                                  |
| `Role`                                            | The IAM role with which ECS calls a load balancer. Deploy can't detect a change outside Notation       |
| `Tags`                                            | The tags as an object. Deploy removes a tag that isn't in your code                                    |

These can't be removed once they are set, only changed: `TaskDefinition`, `DesiredCount`, `CapacityProviderStrategy`, `PlatformVersion`, `NetworkConfiguration`, `DeploymentConfiguration`, `DeploymentController`, `AvailabilityZoneRebalancing`, `PlacementStrategy`, `ServiceConnectConfiguration`, `VolumeConfigurations`, `VpcLatticeConfigurations` and `Monitoring`.

The output is `ServiceArn`.

Deploy needs the permissions `CreateService`, `DescribeServices`, `UpdateService`, `DeleteService`, `TagResource` and `UntagResource` of `ecs`, and `iam:PassRole` for the roles.
