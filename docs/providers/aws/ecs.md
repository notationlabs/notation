# Amazon ECS

Amazon Elastic Container Service (ECS) runs containers. Notation manages the cluster that they run in, the definition of a daemon, and the gateway that shares load balancers between services.

| Class                                                | Manages                                                    | Status       |
| :--------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`ECSCluster`](#cluster)                             | A group of services and tasks, with their shared defaults  | Tested       |
| [`ECSDaemonTaskDefinition`](#daemon-task-definition) | One revision of the containers that run as a daemon        | **Untested** |
| [`ECSGateway`](#gateway)                             | Shared load balancers for the services of several clusters | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

ECS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ecs")
```

Import the classes from the path of the service, `@notation/aws/resources/ecs`.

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
        secrets: [
          {
            name: "API_KEY",
            valueFrom:
              "arn:aws:secretsmanager:eu-west-2:123456789012:secret:collector",
          },
        ],
      },
    ],
  },
});
```

**A container can't have `environment`, and its `logConfiguration` can't have `options`.** Both can hold secrets, which the state would store as plain text, so deploy refuses them. Use `secrets`, `environmentFiles` and `secretOptions` instead, which only refer to a value kept elsewhere. The `awslogs` driver needs `options`, so you can't configure it here. Don't put a secret in any other parameter, such as `command`.

AWS can't change a revision, so only `Tags` can change. For any other change, declare a new resource with another ID, move your daemon to it, then remove the old one. It can have the same `Family`, and AWS then gives it the next revision number.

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
