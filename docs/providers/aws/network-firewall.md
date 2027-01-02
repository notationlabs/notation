# AWS Network Firewall

Network Firewall filters the traffic of a VPC. A VPC endpoint association adds an endpoint of an existing firewall to another subnet, which can be in another VPC.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                | Manages                         | Status       |
| :------------------------------------------------------------------- | :------------------------------ | :----------- |
| [`NetworkFirewallVpcEndpointAssociation`](#vpc-endpoint-association) | An extra endpoint of a firewall | **Untested** |

AWS Network Firewall is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-network-firewall")
```

Import the classes from the path of the service, `@notation/aws/resources/network-firewall`.

## VPC endpoint association

Notation doesn't manage the firewall, so create it outside Notation and use its ARN. It must cover the Availability Zone of the subnet:

```ts [infra/firewall.ts]
import { NetworkFirewallVpcEndpointAssociation } from "@notation/aws/resources/network-firewall";

export const shop = new NetworkFirewallVpcEndpointAssociation("firewall:shop", {
  config: {
    FirewallArn:
      "arn:aws:network-firewall:eu-west-1:123456789012:firewall/central",
    VpcId: "vpc-0123456789abcdef0",
    SubnetMapping: { SubnetId: "subnet-0123456789abcdef0" },
    Description: "Shop VPC",
  },
});
```

**Deploy doesn't wait until the endpoint is ready, and doesn't report an endpoint that fails.** Check in AWS that its status is `READY` before you route traffic to it.

**Remove the routes to the endpoint before you delete the association.** Deploy waits until AWS has deleted it.

Only `Tags` can change. Deploy removes a tag that isn't in your code.

## Reference

| Parameter              | Description                                                                                        |
| :--------------------- | :------------------------------------------------------------------------------------------------- |
| `FirewallArn`, `VpcId` | Required                                                                                           |
| `SubnetMapping`        | Required. `SubnetId`, and optionally `IPAddressType`, which is `"IPV4"`, `"IPV6"` or `"DUALSTACK"` |
| `Description`          | Up to 512 characters                                                                               |
| `Tags`                 | An object, such as `{ team: "network" }`                                                           |

Deploy needs the permissions `CreateVpcEndpointAssociation`, `DescribeVpcEndpointAssociation`, `DeleteVpcEndpointAssociation`, `TagResource` and `UntagResource` of `network-firewall`. Some requests also need `ListFirewalls`.
