# AWS Global Accelerator

Global Accelerator gives an application fixed IP addresses and sends its traffic over the AWS network. A listener accepts the traffic on some ports, and an endpoint group passes it on in one Region.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                            | Manages                                                        | Status       |
| :--------------------------------------------------------------- | :------------------------------------------------------------- | :----------- |
| [`GlobalAcceleratorListener`](#listener-and-endpoint-group)      | The ports of a standard accelerator                            | **Untested** |
| [`GlobalAcceleratorEndpointGroup`](#listener-and-endpoint-group) | The endpoints of a listener in a Region                        | **Untested** |
| [`GlobalAcceleratorCustomRoutingListener`](#custom-routing)      | The ports of a custom routing accelerator                      | **Untested** |
| [`GlobalAcceleratorCustomRoutingEndpointGroup`](#custom-routing) | The destination ports of a custom routing listener in a Region | **Untested** |
| [`GlobalAcceleratorAccelerator`](#accelerator)                   | A standard accelerator with its fixed IP addresses             | **Untested** |
| [`GlobalAcceleratorCustomRoutingAccelerator`](#accelerator)      | A custom routing accelerator                                   | **Untested** |

AWS Global Accelerator is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-global-accelerator")
```

Import the classes from the path of the service, `@notation/aws/resources/global-accelerator`.

The API of Global Accelerator is in `us-west-2`, whichever Regions your endpoints are in, so deploy these resources with that Region.

## Accelerator

```ts [infra/accelerator.ts]
import { GlobalAcceleratorAccelerator } from "@notation/aws/resources/global-accelerator";

export const accelerator = new GlobalAcceleratorAccelerator("shop", {
  config: { Name: "shop", IpAddressType: "IPV4" },
});
```

The output `DnsName` is the name to point your domain at. A standard accelerator with `"DUAL_STACK"` also has `DualStackDnsName`. For custom routing, use `GlobalAcceleratorCustomRoutingAccelerator` with the same parameters.

| Parameter       | Description                                                                                                 |
| :-------------- | :---------------------------------------------------------------------------------------------------------- |
| `Name`          | Required. Up to 64 letters, digits and `-`                                                                  |
| `Enabled`       | Whether it accepts traffic. `true` by default                                                               |
| `IpAddressType` | `"IPV4"` or `"DUAL_STACK"`. Custom routing only has `"IPV4"`                                                |
| `IpAddresses`   | IPv4 addresses of your own that you have brought to AWS. Deploy can't see a change of them outside Notation |
| `Tags`          | An object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code                         |

Deploy refuses to remove `IpAddresses` or the `IpAddressType` of a standard accelerator once it is set, because AWS doesn't document how. Notation doesn't manage flow logs. AWS charges for an accelerator until you delete it, even while it is disabled.

**Destroying an accelerator gives up its IP addresses.** AWS deletes only a disabled accelerator without listeners. To delete one, set `Enabled` to `false` and deploy, which stops its traffic. Then remove it from your code and deploy again. Destroy fails if you skip the first step.

## Listener and endpoint group

This listener accepts HTTPS and sends it to a load balancer in Ireland:

```ts [infra/accelerator.ts]
import {
  GlobalAcceleratorEndpointGroup,
  GlobalAcceleratorListener,
} from "@notation/aws/resources/global-accelerator";

export const https = new GlobalAcceleratorListener("shop:https", {
  config: {
    AcceleratorArn: accelerator.outputRef("AcceleratorArn"),
    Protocol: "TCP",
    PortRanges: [{ FromPort: 443, ToPort: 443 }],
  },
});

export const ireland = new GlobalAcceleratorEndpointGroup("shop:ireland", {
  config: {
    ListenerArn: https.outputRef("ListenerArn"),
    EndpointGroupRegion: "eu-west-1",
    HealthCheckPort: 443,
    PortOverrides: [],
    EndpointConfigurations: [
      {
        EndpointId:
          "arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/shop/0123456789abcdef",
        Weight: 128,
      },
    ],
  },
});
```

**An update sends the whole list of endpoints**, so AWS removes an endpoint that isn't in `EndpointConfigurations`, such as one that someone added in the console. Plan doesn't show that, because deploy can't compare the endpoints in AWS with your code.

The accelerator of a listener can't change, and neither can the listener or Region of an endpoint group. A listener can have one endpoint group per Region, and deploy fails if there already is one.

| Endpoint group parameter                       | Description                                                                          |
| :--------------------------------------------- | :----------------------------------------------------------------------------------- |
| `EndpointConfigurations`                       | Required. Up to 10 endpoints, or `[]`                                                |
| `HealthCheckPort`                              | Required. For load balancers, AWS uses the health check of the load balancer instead |
| `PortOverrides`                                | Required. Maps a `ListenerPort` to an `EndpointPort`, or `[]`                        |
| `TrafficDialPercentage`                        | The share of the Region's traffic to accept. 100 by default                          |
| `HealthCheckProtocol`, `HealthCheckPath`       | `"TCP"` and `"/"` by default                                                         |
| `HealthCheckIntervalSeconds`, `ThresholdCount` | 30 and 3 by default                                                                  |

`ClientAffinity` of a listener is `"NONE"` by default. Set it to `"SOURCE_IP"` to send a client to the same endpoint each time.

## Custom routing

A custom routing accelerator maps each of its ports to a port of an instance in your subnets:

```ts [infra/accelerator.ts]
import {
  GlobalAcceleratorCustomRoutingEndpointGroup,
  GlobalAcceleratorCustomRoutingListener,
} from "@notation/aws/resources/global-accelerator";

export const games = new GlobalAcceleratorCustomRoutingListener("games", {
  config: {
    AcceleratorArn:
      "arn:aws:globalaccelerator::123456789012:accelerator/5678abcd-abcd-1234-abcd-1234abcdefgh",
    PortRanges: [{ FromPort: 10000, ToPort: 30000 }],
  },
});

export const gameServers = new GlobalAcceleratorCustomRoutingEndpointGroup(
  "games:ireland",
  {
    config: {
      ListenerArn: games.outputRef("ListenerArn"),
      EndpointGroupRegion: "eu-west-1",
      DestinationConfigurations: [
        { FromPort: 7000, ToPort: 7010, Protocols: ["UDP"] },
      ],
    },
  },
);
```

Nothing of a custom routing endpoint group can change. Notation doesn't manage its subnets, so add them outside Notation. **A delete of the group also removes its subnets from the accelerator.** AWS refuses to remove listener ports that a subnet uses.

## Permissions

Deploy needs the `globalaccelerator` permissions to create, describe, update and delete each resource that you declare, such as `CreateListener`, `DescribeListener`, `UpdateListener` and `DeleteListener`. A custom routing endpoint group needs no update permission. An accelerator also needs `ListTagsForResource`, `TagResource` and `UntagResource`.
