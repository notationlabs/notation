# AWS Direct Connect

AWS Direct Connect is a physical network line between your network and AWS. Notation can order a dedicated connection, which is a port on an AWS router at a Direct Connect location. It can also bundle ports, and create the gateway that links them to your VPCs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                                        | Status       |
| :-------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`DirectConnectConnection`](#connection)            | A dedicated connection                         | **Untested** |
| [`DirectConnectLag`](#link-aggregation-group)       | Several connections that work as one           | **Untested** |
| [`DirectConnectGateway`](#gateway)                  | A gateway from Direct Connect to your networks | **Untested** |
| [`DirectConnectResiliencyGroup`](#resiliency-group) | A group with a target for its resiliency       | **Untested** |
| [`DirectConnectInterconnect`](#interconnect)        | A connection of a Direct Connect Partner       | **Untested** |

Direct Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-direct-connect")
```

## Connection

Import the class from the path of the service, `@notation/aws/resources/direct-connect`. This orders a 1 Gbps port at a location in London:

```ts [infra/network.ts]
import { DirectConnectConnection } from "@notation/aws/resources/direct-connect";

export const office = new DirectConnectConnection("office", {
  config: {
    ConnectionName: "office",
    Location: "EqLD5", // the code of a Direct Connect location
    Bandwidth: "1Gbps",
    BillingMode: "PayAsYouGo",
  },
});
```

**A deploy only orders the port.** AWS then sends a Letter of Authorization, which the location needs to connect your cable. AWS bills for the port once it is active, or 90 days after the letter if that is earlier.

**Destroying a connection gives up the port.** A new one needs a new letter and a new cable. AWS refuses the delete while the connection has virtual interfaces. Cancel the cable and any network line of another company yourself.

Deploy can change `ConnectionName` and `BillingMode`. It refuses a change of the other parameters, and doesn't detect one that someone else makes.

Notation doesn't manage:

- connections that a Direct Connect Partner hosts for you
- virtual interfaces
- the move of a connection to a link aggregation group (LAG), though `LagId` can put a new connection in an existing LAG
- the tags of a connection
- its MACsec encryption mode and keys. `RequestMACSec` only asks for a port that can use MACsec

## Link aggregation group

This orders two ports and bundles them in a LAG:

```ts [infra/network.ts]
import { DirectConnectLag } from "@notation/aws/resources/direct-connect";

export const officeLag = new DirectConnectLag("office-lag", {
  config: {
    LagName: "office",
    NumberOfConnections: 2,
    ConnectionsBandwidth: "10Gbps",
    Location: "EqLD5",
  },
});
```

**Destroying a LAG keeps its connections, and AWS still bills for them.** Delete them yourself, also those that the deploy ordered. AWS refuses to delete a LAG with virtual interfaces or hosted connections.

With `ConnectionId`, AWS moves an existing connection to the new LAG and counts it in `NumberOfConnections`. **The connection is briefly interrupted**, and its virtual interfaces move too.

Only `LagName` can change. Deploy doesn't detect a change of the other parameters. It doesn't manage the minimum number of links, the MACsec encryption mode or the tags of a LAG. If you set the first two elsewhere, a change of `LagName` might reset them. `ChildConnectionTags` only applies to the connections that the deploy orders.

## Gateway

```ts [infra/network.ts]
import { DirectConnectGateway } from "@notation/aws/resources/direct-connect";

export const gateway = new DirectConnectGateway("gateway", {
  config: { DirectConnectGatewayName: "shop", AmazonSideAsn: 64512 },
});
```

A gateway is global. Use its output `DirectConnectGatewayId` for your virtual interfaces and gateway associations, which Notation doesn't manage. Remove these before you destroy the gateway, because AWS otherwise refuses.

Deploy can change the name, but not `AmazonSideAsn`. It doesn't manage the tags of a gateway.

## Resiliency group

```ts [infra/network.ts]
import { DirectConnectResiliencyGroup } from "@notation/aws/resources/direct-connect";

export const resilient = new DirectConnectResiliencyGroup("resilient", {
  config: {
    ResiliencyGroupName: "shop",
    IntendedResiliencyModel: "high-resiliency",
  },
});
```

The model is `"maximum-resiliency"`, `"high-resiliency"` or `"basic-resiliency"`, and can't change. Deploy can change the name and `Tags`.

## Interconnect

**Only a Direct Connect Partner can create or delete an interconnect.** It takes `InterconnectName`, `Bandwidth` and `Location`, and optionally `LagId`, `ProviderName` and `RequestMACSec`. Nothing can change after the create, and deploy only checks that the interconnect exists. It doesn't manage the tags.

As with a connection, a deploy only orders the port, and destroying the interconnect gives it up.

## Permissions

| Resource         | Permissions of `directconnect`                                                                                                  |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| Connection       | `CreateConnection`, `DescribeConnections`, `UpdateConnection`, `UpdateConnectionsBillingMode`, `DeleteConnection`               |
| LAG              | `CreateLag`, `DescribeLags`, `UpdateLag`, `DeleteLag`, and `TagResource` for `ChildConnectionTags`                              |
| Gateway          | `CreateDirectConnectGateway`, `DescribeDirectConnectGateways`, `UpdateDirectConnectGateway`, `DeleteDirectConnectGateway`       |
| Resiliency group | `CreateResiliencyGroup`, `GetResiliencyGroup`, `UpdateResiliencyGroup`, `DeleteResiliencyGroup`, `TagResource`, `UntagResource` |
| Interconnect     | `CreateInterconnect`, `DescribeInterconnects`, `DeleteInterconnect`                                                             |
