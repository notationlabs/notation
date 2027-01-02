# AWS Elemental MediaConnect

MediaConnect transports live video. A flow receives a stream and sends it to other places. A gateway and its bridges connect your own network to flows. A router sends any of its inputs to any of its outputs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                                  | Status       |
| :---------------------------------------------- | :--------------------------------------- | :----------- |
| [`MediaConnectFlow`](#flow)                     | A stream with its sources and outputs    | **Untested** |
| [`MediaConnectGateway`](#gateway-and-bridge)    | The connection to your own network       | **Untested** |
| [`MediaConnectBridge`](#gateway-and-bridge)     | A stream through a gateway               | **Untested** |
| [`MediaConnectRouterNetworkInterface`](#router) | The network of router inputs and outputs | **Untested** |
| [`MediaConnectRouterInput`](#router)            | A stream that enters the router          | **Untested** |
| [`MediaConnectRouterOutput`](#router)           | A stream that leaves the router          | **Untested** |
| [`MediaConnectSourceEndpoint`](#endpoints)      | A registered sender                      | **Untested** |
| [`MediaConnectDestinationEndpoint`](#endpoints) | A registered receiver                    | **Untested** |

MediaConnect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediaconnect")
```

Import the classes from the path of the service, `@notation/aws/resources/mediaconnect`.

**Notation doesn't start or stop anything.** Start flows, bridges, router inputs and router outputs in AWS. Stop them there before you destroy them, because AWS refuses to delete them while they run.

## Flow

```ts [infra/broadcast.ts]
import { MediaConnectFlow } from "@notation/aws/resources/mediaconnect";

export const studio = new MediaConnectFlow("broadcast:studio", {
  config: {
    Name: "studio",
    Source: {
      Name: "camera",
      Protocol: "rtp",
      IngestPort: 5000,
      WhitelistCidr: "203.0.113.0/24",
    },
    Outputs: [
      {
        Name: "partner",
        Protocol: "rtp",
        Destination: "198.51.100.10",
        Port: 5000,
      },
    ],
  },
});
```

Use `Sources` instead of `Source` for a flow with several sources.

**Deploy sets the sources, outputs, entitlements, media streams and VPC interfaces only when it creates the flow.** To change them later, use AWS and keep the old values in your code. Deploy refuses such a change, and doesn't notice one in AWS. `Name` and `AvailabilityZone` can't change either.

Stop the flow before you change `FlowSize`.

## Gateway and bridge

```ts [infra/broadcast.ts]
import {
  MediaConnectBridge,
  MediaConnectGateway,
} from "@notation/aws/resources/mediaconnect";

export const gateway = new MediaConnectGateway("broadcast:gateway", {
  config: {
    Name: "office",
    EgressCidrBlocks: ["203.0.113.0/24"],
    Networks: [{ Name: "production", CidrBlock: "10.0.0.0/24" }],
  },
});

export const bridge = new MediaConnectBridge("broadcast:bridge", {
  config: {
    Name: "camera",
    PlacementArn: gateway.outputRef("GatewayArn"),
    IngressGatewayBridge: { MaxBitrate: 20000000, MaxOutputs: 2 },
    Sources: [
      {
        NetworkSource: {
          Name: "camera",
          MulticastIp: "239.0.0.1",
          NetworkName: "production",
          Port: 5000,
          Protocol: "rtp",
        },
      },
    ],
  },
});
```

A gateway can't change after the create. Register an instance on the gateway before you create a bridge. So deploy the gateway first, and the bridge later.

A bridge has either `IngressGatewayBridge`, to send video to AWS, or `EgressGatewayBridge`, to send video from AWS to your network. Deploy can change their limits and `SourceFailoverConfig`. It sets `Sources` and `Outputs` only on create, as for a flow.

Before you delete a gateway, delete its bridges and deregister its instances. Notation doesn't manage the tags of bridges and gateways.

## Router

```ts [infra/broadcast.ts]
import {
  MediaConnectRouterInput,
  MediaConnectRouterNetworkInterface,
  MediaConnectRouterOutput,
} from "@notation/aws/resources/mediaconnect";

export const network = new MediaConnectRouterNetworkInterface(
  "broadcast:network",
  {
    config: {
      Name: "public",
      Configuration: {
        Public: { AllowRules: [{ Cidr: "203.0.113.0/24" }] },
      },
    },
  },
);

export const input = new MediaConnectRouterInput("broadcast:input", {
  config: {
    Name: "camera",
    MaximumBitrate: 20000000,
    RoutingScope: "REGIONAL",
    Tier: "INPUT_20",
    Configuration: {
      Standard: {
        NetworkInterfaceArn: network.outputRef("Arn"),
        Protocol: "RTP",
        ProtocolConfiguration: { Rtp: { Port: 5000 } },
      },
    },
  },
});

export const output = new MediaConnectRouterOutput("broadcast:output", {
  config: {
    Name: "partner",
    MaximumBitrate: 20000000,
    RoutingScope: "REGIONAL",
    Tier: "OUTPUT_20",
    Configuration: {
      Standard: {
        NetworkInterfaceArn: network.outputRef("Arn"),
        Protocol: "RTP",
        ProtocolConfiguration: {
          Rtp: { DestinationAddress: "198.51.100.10", DestinationPort: 5000 },
        },
      },
    },
  },
});
```

Deploy doesn't choose which input an output gets. Do that in AWS. When you delete an input or output, AWS removes its routes. Delete the inputs and outputs of a network interface before the interface itself. `AvailabilityZone` can't change.

## Endpoints

An endpoint registers a sender or a receiver, so that you can connect the two in AWS:

```ts [infra/broadcast.ts]
import { MediaConnectSourceEndpoint } from "@notation/aws/resources/mediaconnect";

export const sender = new MediaConnectSourceEndpoint("broadcast:sender", {
  config: {
    Description: "Camera in the studio",
    Configuration: {
      Standard: {
        Name: "camera",
        SourceNetworkingConfiguration: {
          Public: { SourceAllowRules: [{ Cidr: "203.0.113.0/24" }] },
        },
        ProtocolConfiguration: {
          Rtp: {
            DestinationIngestPort: 5000,
            ForwardErrorCorrectionState: "DISABLED",
          },
        },
      },
    },
  },
});
```

`MediaConnectDestinationEndpoint` registers a receiver in the same way, with `DestinationNetworkingConfiguration`. Instead of `Standard`, an endpoint can have the ARN of a router output or input, in `RouterOutput` or `RouterInput`.

Deleting an endpoint disconnects it and stops sharing it with other accounts. Notation doesn't manage the tags of endpoints, because AWS doesn't document how to change them.

## Secrets

Encryption takes the ARN of a secret in Secrets Manager, so the state doesn't contain the key.

**Notation doesn't support RTMP stream names or `StreamId`.** Both can work like a password, and deploy would write them to the state as plain text. So deploy refuses a config with these parts:

- `RtmpPushSettings` of a flow output, and `RtmpPush` of a router output
- `NamingConfiguration.Manual` of a flow source or a router input. Use `Automatic`, and AWS chooses the names
- `StreamId` of a source or an output of a flow
- `StreamId` in `SrtCaller` of a router input or output, and in `SrtListener` of an endpoint

If a stream needs one of these parts, create its flow, router resource or endpoint outside Notation. Don't add a `StreamId` in AWS to a router resource or endpoint that Notation manages, because the next update might remove it. Deploy doesn't notice such a change.

## Limits

- **Leave out `RegionName`, or set it to the Region of your app.** The router resources and endpoints have this parameter. AWS doesn't say whether it finds a resource from another Region. If it doesn't, deploy creates the resource again.
- Deploy refuses to remove an optional parameter once it is set, because AWS doesn't document how. Set another value instead.
- Deploy doesn't notice a change of a fixed parameter outside Notation.

## Permissions

Deploy needs these permissions of `mediaconnect`, and `iam:PassRole` for each role that a resource names:

| Resource                 | Permissions                                                                                                                 |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| Flow                     | `CreateFlow`, `DescribeFlow`, `UpdateFlow`, `DeleteFlow`, `ListTagsForResource`, `TagResource`, `UntagResource`             |
| Gateway                  | `CreateGateway`, `DescribeGateway`, `DeleteGateway`                                                                         |
| Bridge                   | `CreateBridge`, `DescribeBridge`, `UpdateBridge`, `DeleteBridge`                                                            |
| Router network interface | `CreateRouterNetworkInterface`, `GetRouterNetworkInterface`, `UpdateRouterNetworkInterface`, `DeleteRouterNetworkInterface` |
| Router input             | `CreateRouterInput`, `GetRouterInput`, `UpdateRouterInput`, `DeleteRouterInput`                                             |
| Router output            | `CreateRouterOutput`, `GetRouterOutput`, `UpdateRouterOutput`, `DeleteRouterOutput`                                         |
| Source endpoint          | `RegisterSourceEndpoint`, `GetSourceEndpoint`, `UpdateSourceEndpoint`, `DeregisterSourceEndpoint`                           |
| Destination endpoint     | `RegisterDestinationEndpoint`, `GetDestinationEndpoint`, `UpdateDestinationEndpoint`, `DeregisterDestinationEndpoint`       |

These features need more permissions:

- Tags of a new resource: `TagResource`. To change the tags of a router resource: `TagGlobalResource` and `UntagGlobalResource`
- A new flow: `AddFlowSources`, `AddFlowOutputs`, `AddFlowMediaStreams`, `AddFlowVpcInterfaces` and `GrantFlowEntitlements`, for the parts that it has. To delete it: `RemoveFlowSource`, `RemoveFlowOutput`, `RemoveFlowMediaStream`, `RemoveFlowVpcInterface` and `RevokeFlowEntitlement`
- A new bridge: `AddBridgeSources` and `AddBridgeOutputs`. To delete it: `RemoveBridgeSource` and `RemoveBridgeOutput`
- A router input or output: `AssociateRouterNetworkInterface`. If it is connected to a flow, also `UpdateFlowOutput` or `UpdateFlowSource`. If AWS manages its endpoint, also the permissions to register and deregister that endpoint
