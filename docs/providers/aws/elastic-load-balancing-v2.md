# AWS Elastic Load Balancing

An Application, Network or Gateway Load Balancer sends traffic to a target group. The group lists the servers, IP addresses or functions that can answer, and says how AWS checks that they are healthy.

| Class                                                | Manages                             |
| :--------------------------------------------------- | :---------------------------------- |
| [`ElasticLoadBalancingV2TargetGroup`](#target-group) | A target group and its health check |

Elastic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing-v2")
```

Import the class from the path of the service, `@notation/aws/resources/elastic-load-balancing-v2`.

Notation doesn't manage the load balancers, their listeners or the targets yet, so create those with another tool. For the previous generation, see [Classic Load Balancer](./elastic-load-balancing.md).

## Target group

This group sends HTTP requests to port 8080 of the targets, and asks each one for `/health` every 15 seconds:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2TargetGroup } from "@notation/aws/resources/elastic-load-balancing-v2";

export const web = new ElasticLoadBalancingV2TargetGroup("web", {
  config: {
    TargetGroupName: "shop-web",
    TargetType: "ip",
    Protocol: "HTTP",
    Port: 8080,
    VpcId: "vpc-0123456789abcdef0",
    HealthCheckPath: "/health",
    HealthCheckIntervalSeconds: 15,
    Matcher: { HttpCode: "200-299" },
    Tags: { app: "shop" },
  },
});
```

**A new group has no targets.** Register them with another tool, and give `web.outputRef("TargetGroupArn")` to other resources that need the group.

These parameters are fixed when AWS creates the group:

| Parameter                  | Description                                                                         |
| :------------------------- | :---------------------------------------------------------------------------------- |
| `TargetGroupName`          | Required. Up to 32 letters, digits and hyphens. It can't start or end with a hyphen |
| `TargetType`               | `"instance"`, `"ip"`, `"lambda"` or `"alb"`. Defaults to `"instance"`               |
| `VpcId`                    | The VPC of the targets. Required unless `TargetType` is `"lambda"`                  |
| `Protocol`, `Port`         | How the load balancer reaches the targets. Leave out `Port` for a Lambda function   |
| `ProtocolVersion`          | The version of HTTP, for the protocols `"HTTP"` and `"HTTPS"`                       |
| `IpAddressType`            | `"ipv4"` or `"ipv6"`                                                                |
| `TargetControlPort`        | The port of the target control agent, which turns on the target optimizer           |
| `QuicCidEncryptionEnabled` | Whether to encrypt QUIC connection IDs, for the protocols `"QUIC"` and `"TCP_QUIC"` |

Deploy can change these in place:

| Parameter                                          | Description                                                                          |
| :------------------------------------------------- | :----------------------------------------------------------------------------------- |
| `HealthCheckEnabled`                               | Whether AWS checks the targets. Only a group for a Lambda function can turn this off |
| `HealthCheckProtocol`, `HealthCheckPort`           | Where AWS sends the check                                                            |
| `HealthCheckPath`                                  | The path of an HTTP or HTTPS check                                                   |
| `HealthCheckIntervalSeconds`                       | `5` to `300`                                                                         |
| `HealthCheckTimeoutSeconds`                        | `2` to `120`                                                                         |
| `HealthyThresholdCount`, `UnhealthyThresholdCount` | The number of checks in a row that change the state of a target, from `2` to `10`    |
| `Matcher`                                          | The codes of a healthy answer, as `HttpCode` or `GrpcCode`                           |
| `Tags`                                             | An object with a value for each key                                                  |

Once your code sets a health check parameter, deploy refuses to remove it, because Notation can't reset it. Set the value that you want instead.

### Replace or destroy a target group

**Deleting a target group removes its targets from it, and loses its attributes.** The servers themselves keep running. A change of a fixed parameter replaces the group, so [loss protection](../../core/reconciliation.md#loss-protection) refuses it unless you pass `--override-loss-protection`. To keep the traffic flowing, declare a second group with another ID and name, move the listener to it, then remove the first.

AWS refuses to delete a group while a listener or a rule uses it.

### Names that are taken

Deploy fails if the account already has a target group with the same name in the Region, and never knowingly takes it over. It searches for the name just before it creates the group. If someone else creates a group with the same name and settings between these two calls, AWS returns that group and deploy takes it for its own.

If a deploy stops while AWS creates the group, the next one can refuse the group that it finds. Check that the group is yours, delete it, then deploy again.

### What deploy doesn't see

- **Attributes** – Deploy doesn't manage settings such as `deregistration_delay.timeout_seconds` or stickiness. It leaves them as they are.
- **Fixed parameters** – Deploy doesn't compare them with AWS.

## Permissions

Deploy needs these permissions of `elasticloadbalancing`: `CreateTargetGroup`, `DescribeTargetGroups`, `ModifyTargetGroup`, `DeleteTargetGroup`, `DescribeTags`, `AddTags` and `RemoveTags`.
