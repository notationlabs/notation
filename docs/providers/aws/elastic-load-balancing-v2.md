# Application and Network Load Balancers

A listener takes connections on a port of an Application, Network or Gateway Load Balancer, and decides where they go.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still update and destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ElasticLoadBalancingV2Listener`](#listener) | A port of a load balancer and its default actions | **Untested** |

Elastic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing-v2")
```

Create the load balancer and its target groups outside Notation. For a Classic Load Balancer, see [its own page](./elastic-load-balancing.md).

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

Deploy needs these `elasticloadbalancing` permissions: `CreateListener`, `DescribeListeners`, `ModifyListener`, `DeleteListener`, `AddTags`, `RemoveTags` and `DescribeTags`.
