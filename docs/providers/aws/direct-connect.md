# AWS Direct Connect

AWS Direct Connect is a physical network line between your network and AWS. Notation can order a dedicated connection, which is a port on an AWS router at a Direct Connect location.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                    | Manages                | Status       |
| :--------------------------------------- | :--------------------- | :----------- |
| [`DirectConnectConnection`](#connection) | A dedicated connection | **Untested** |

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
- virtual interfaces and link aggregation groups (LAGs), though `LagId` can put a new connection in an existing LAG
- the tags of a connection
- its MACsec encryption mode and keys. `RequestMACSec` only asks for a port that can use MACsec

## Permissions

Deploy needs the permissions `CreateConnection`, `DescribeConnections`, `UpdateConnection`, `UpdateConnectionsBillingMode` and `DeleteConnection` of `directconnect`.
