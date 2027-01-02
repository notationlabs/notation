# Classic Load Balancer

A Classic Load Balancer is the previous generation of AWS load balancers. A policy holds settings for its listeners or servers, such as which TLS versions they accept.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ElasticLoadBalancingPolicy`](#policy) | A named policy of a load balancer | **Untested** |

Classic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing")
```

Notation doesn't manage the load balancers themselves.

## Policy

This policy keeps a visitor on the same server for an hour:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingPolicy } from "@notation/aws/resources/elastic-load-balancing";

export const sticky = new ElasticLoadBalancingPolicy("sticky", {
  config: {
    LoadBalancerName: "shop-web",
    PolicyName: "shop-sticky-1h",
    PolicyTypeName: "LBCookieStickinessPolicyType",
    PolicyAttributes: [
      { AttributeName: "CookieExpirationPeriod", AttributeValue: "3600" },
    ],
  },
});
```

**The policy has no effect until you enable it** on a listener or a server port, which Notation doesn't do.

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerName` | Required. The load balancer that has the policy |
| `PolicyName` | Required. Unique in the load balancer |
| `PolicyTypeName` | Required. `aws elb describe-load-balancer-policy-types` lists the types and their attributes |
| `PolicyAttributes` | The settings, each with an `AttributeName` and an `AttributeValue` |

- **Nothing can change.** Deploy refuses a change of any parameter. Declare a new policy with another ID and name, enable it instead of the old one, then remove the old one.
- **Existing names** – Deploy fails if the load balancer already has a policy with this name.
- **Destroy** – AWS refuses to delete a policy that is enabled.

Deploy only checks that the policy still exists. It can't see whether its attributes differ from your code.

Deploy needs the permissions `CreateLoadBalancerPolicy`, `DescribeLoadBalancerPolicies` and `DeleteLoadBalancerPolicy` of `elasticloadbalancing`.
