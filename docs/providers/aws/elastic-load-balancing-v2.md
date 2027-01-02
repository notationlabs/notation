# AWS Elastic Load Balancing

An Application, Network or Gateway Load Balancer sends traffic to a target group. The group lists the servers, IP addresses or functions that can answer, and says how AWS checks that they are healthy. A listener takes connections on a port of the load balancer, and decides where they go.

| Class                                                | Manages                                           | Status       |
| :--------------------------------------------------- | :------------------------------------------------ | :----------- |
| [`ElasticLoadBalancingV2TargetGroup`](#target-group) | A target group and its health check               |              |
| [`ElasticLoadBalancingV2Listener`](#listener)        | A port of a load balancer and its default actions | **Untested** |

> **The listener is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still update and destroy it.

Elastic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing-v2")
```

Import the classes from the path of the service, `@notation/aws/resources/elastic-load-balancing-v2`.

Notation doesn't manage the load balancers, the rules of their listeners or the targets yet, so create those with another tool. For the previous generation, see [Classic Load Balancer](./elastic-load-balancing.md).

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

## Listener

This listener sends visitors from HTTP to HTTPS:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2Listener } from "@notation/aws/resources/elastic-load-balancing-v2";

export const http = new ElasticLoadBalancingV2Listener("http", {
  config: {
    LoadBalancerArn:
      "arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/shop/50dc6c495c0c9188",
    Protocol: "HTTP",
    Port: 80,
    DefaultActions: [
      {
        Type: "redirect",
        RedirectConfig: {
          Protocol: "HTTPS",
          Port: "443",
          StatusCode: "HTTP_301",
        },
      },
    ],
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerArn` | Required. Can't change |
| `DefaultActions` | Required. What happens to a request that no rule matches. The last action is `"forward"`, `"redirect"` or `"fixed-response"` |
| `Protocol` | `"HTTP"` or `"HTTPS"` for an Application Load Balancer. `"TCP"`, `"TLS"`, `"UDP"`, `"TCP_UDP"`, `"QUIC"` or `"TCP_QUIC"` for a Network Load Balancer |
| `Port` | 1 to 65535. Leave out `Port` and `Protocol` for a Gateway Load Balancer |
| `Certificates` | The default certificate of an HTTPS or TLS listener, as one `CertificateArn` |
| `SslPolicy` | The TLS versions and ciphers of an HTTPS or TLS listener |
| `AlpnPolicy` | The ALPN policy of a TLS listener |
| `MutualAuthentication` | How the listener checks client certificates |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

**Deleting a listener stops the traffic on its port.** Its rules are deleted too, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

- **Existing listeners** – Deploy refuses a port that already has a listener. Without `Port`, it refuses a load balancer that has any listener. If someone else creates the same listener at the same moment, deploy could take it over.
- **Interrupted deploys** – If a deploy stops while it creates the listener, the next one refuses the listener that it finds. Delete that listener if it is yours, then deploy again.
- **Removing a parameter** – Deploy refuses to remove an optional parameter other than `Tags`, because AWS would keep the old value. You can set another value.
- **From HTTPS to HTTP** – Deploy refuses this change, because it would remove the certificate. Declare another listener instead.
- **Repeated changes** – AWS can add members to `DefaultActions` or `MutualAuthentication`. If each deploy plans the same change, copy the value that the plan shows as the current one.

Notation has no OpenID Connect action, because its client secret would end up in the deployment's state. It also doesn't manage the rules, further certificates or attributes of a listener, such as its TCP idle timeout.

## Permissions

Deploy needs these permissions of `elasticloadbalancing`.

- **Target group** – `CreateTargetGroup`, `DescribeTargetGroups`, `ModifyTargetGroup`, `DeleteTargetGroup`, `DescribeTags`, `AddTags` and `RemoveTags`.
- **Listener** – `CreateListener`, `DescribeListeners`, `ModifyListener`, `DeleteListener`, `AddTags`, `RemoveTags` and `DescribeTags`.
