# AWS Network Manager

Network Manager describes a company's network in one place. A global network holds your sites, devices and links, and a Cloud WAN core network can connect your VPCs and transit gateways across Regions.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                                | Status       |
| :--------------------------------------------------------------------------- | :----------------------------------------------------- | :----------- |
| [`NetworkManagerGlobalNetwork`](#global-network-and-sites)                   | The container of all the other resources               | **Untested** |
| [`NetworkManagerSite`](#global-network-and-sites)                            | A place, such as an office                             | **Untested** |
| [`NetworkManagerLink`](#devices-and-links)                                   | An internet connection of a site                       | **Untested** |
| [`NetworkManagerDevice`](#devices-and-links)                                 | A router or another appliance                          | **Untested** |
| [`NetworkManagerConnection`](#devices-and-links)                             | A connection between two devices                       | **Untested** |
| [`NetworkManagerLinkAssociation`](#link-association) | A link that a device uses | **Untested** |
| [`NetworkManagerTransitGatewayRegistration`](#transit-gateway-registration) | A transit gateway in a global network | **Untested** |
| [`NetworkManagerCustomerGatewayAssociation`](#gateway-and-peer-associations) | The device of a customer gateway | **Untested** |
| [`NetworkManagerTransitGatewayConnectPeerAssociation`](#gateway-and-peer-associations) | The device of a transit gateway Connect peer | **Untested** |
| [`NetworkManagerConnectPeerAssociation`](#gateway-and-peer-associations) | The device of a core network Connect peer | **Untested** |
| [`NetworkManagerAttachmentRoutingPolicyLabel`](#routing-policy-label) | The routing policy label of an attachment | **Untested** |
| [`NetworkManagerCoreNetwork`](#core-network)                                 | A Cloud WAN core network                               | **Untested** |
| [`NetworkManagerCoreNetworkPrefixListAssociation`](#prefix-list-association) | A prefix list that a core network's policy can use     | **Untested** |
| [`NetworkManagerTransitGatewayPeering`](#transit-gateway-peering)            | A peering between a core network and a transit gateway | **Untested** |
| [`NetworkManagerConnectPeer`](#connect-peer)                                 | A tunnel or direct BGP peer of an appliance            | **Untested** |
| [`NetworkManagerContextStore`](#context-store)                               | A store of context records about the network           | **Untested** |
| [`NetworkManagerSseConnect`](#sse-connect)                                   | A connection to a security service edge (SSE) provider | **Untested** |
| [`NetworkManagerSseConnectTransitGatewayAttachment`](#sse-connect)           | The attachment of an SSE connect to a transit gateway  | **Untested** |
| [`NetworkManagerNetworkScope`](#network-scope) | The accounts and regions that AWS Ops Agent can look at | **Untested** |

AWS Network Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-networkmanager")
```

Import the classes from the path of the service, `@notation/aws/resources/networkmanager`.

## What the resources have in common

- **Parents are fixed.** Deploy refuses a change of the global network, core network, site or transit gateway that a resource belongs to. The exception is the site of a device. To move another resource, declare a new one with another ID and remove the old one.
- **Deploy waits** until AWS has finished creating, changing or deleting a resource.
- **`Tags` is an object**, such as `{ team: "network" }`. Deploy removes a tag that isn't in your code. Transit gateway peerings, Connect peers, registrations, labels and associations have no tags in Notation.
- **Associations, registrations and labels aren't taken over.** Deploy reads first and refuses one that already exists. If someone else creates the same one between the read and the create, deploy takes it over or overwrites it.

## Global network and sites

Sites belong to a global network:

```ts [infra/network.ts]
import {
  NetworkManagerGlobalNetwork,
  NetworkManagerSite,
} from "@notation/aws/resources/networkmanager";

export const network = new NetworkManagerGlobalNetwork("network", {
  config: { Description: "Offices and warehouses" },
});

export const london = new NetworkManagerSite("network:london", {
  config: {
    GlobalNetworkId: network.outputRef("GlobalNetworkId"),
    Description: "London office",
    Location: { Address: "1 Example Street, London" },
  },
});

export const leeds = new NetworkManagerSite("network:leeds", {
  config: {
    GlobalNetworkId: network.outputRef("GlobalNetworkId"),
    Description: "Leeds warehouse",
    Location: {},
  },
});
```

`Location` is required and can be `{}`. To clear `Address`, `Latitude` or `Longitude` later, set it to `""`. AWS doesn't document that it clears a value that an update leaves out.

AWS refuses to delete a global network that still has sites, devices, links, core networks or registered transit gateways, including the ones that Notation doesn't manage.

## Devices and links

A device and a link can each belong to a site, and a connection joins two devices:

```ts [infra/network.ts]
import {
  NetworkManagerConnection,
  NetworkManagerDevice,
  NetworkManagerLink,
} from "@notation/aws/resources/networkmanager";

const GlobalNetworkId = network.outputRef("GlobalNetworkId");

export const fibre = new NetworkManagerLink("network:london-fibre", {
  config: {
    GlobalNetworkId,
    SiteId: london.outputRef("SiteId"),
    Type: "broadband",
    Bandwidth: { UploadSpeed: 100, DownloadSpeed: 500 },
  },
});

export const londonRouter = new NetworkManagerDevice("network:london-router", {
  config: {
    GlobalNetworkId,
    SiteId: london.outputRef("SiteId"),
    Type: "router",
    Location: {},
    AWSLocation: {},
  },
});

export const leedsRouter = new NetworkManagerDevice("network:leeds-router", {
  config: {
    GlobalNetworkId,
    SiteId: leeds.outputRef("SiteId"),
    Type: "router",
    Location: {},
    AWSLocation: {},
  },
});

export const officeToWarehouse = new NetworkManagerConnection(
  "network:london-leeds",
  {
    config: {
      GlobalNetworkId,
      DeviceId: londonRouter.outputRef("DeviceId"),
      ConnectedDeviceId: leedsRouter.outputRef("DeviceId"),
    },
  },
);
```

Speeds are in Mbps. `Location` and `AWSLocation` of a device are required and can be `{}`. `AWSLocation` takes the `Zone` and `SubnetArn` of a device that runs in AWS. Set a value inside them to `""` to clear it.

The two devices of a connection can't change. Its `LinkId` and `ConnectedLinkId` can.

## Link association

A link association says which device uses a link. The two must be in the same site:

```ts [infra/network.ts]
import { NetworkManagerLinkAssociation } from "@notation/aws/resources/networkmanager";

export const londonUplink = new NetworkManagerLinkAssociation(
  "network:london-uplink",
  {
    config: {
      GlobalNetworkId,
      DeviceId: londonRouter.outputRef("DeviceId"),
      LinkId: fibre.outputRef("LinkId"),
    },
  },
);
```

A device can have many links, and a link many devices. Nothing of an association can change. Remove the association before you delete the link or the device, and first remove the customer gateway associations that use the link.

## Transit gateway registration

Registering a transit gateway shows it and its attachments in the global network:

```ts [infra/network.ts]
import { NetworkManagerTransitGatewayRegistration } from "@notation/aws/resources/networkmanager";

export const hub = new NetworkManagerTransitGatewayRegistration("network:hub", {
  config: {
    GlobalNetworkId,
    TransitGatewayArn:
      "arn:aws:ec2:eu-west-1:123456789012:transit-gateway/tgw-0123456789abcdef0",
  },
});
```

The account of the global network must own the transit gateway, which can be registered in only one global network. **Destroying a registration also removes the customer gateway associations of the transit gateway.** The transit gateway and its attachments stay.

## Gateway and peer associations

These three say which of your devices is at the other end of a VPN or a Connect peer:

```ts [infra/network.ts]
import {
  NetworkManagerConnectPeerAssociation,
  NetworkManagerCustomerGatewayAssociation,
  NetworkManagerTransitGatewayConnectPeerAssociation,
} from "@notation/aws/resources/networkmanager";

const device = {
  GlobalNetworkId,
  DeviceId: londonRouter.outputRef("DeviceId"),
};

export const vpnDevice = new NetworkManagerCustomerGatewayAssociation(
  "network:vpn-device",
  {
    dependencies: { hub }, // register the transit gateway first
    config: {
      ...device,
      CustomerGatewayArn:
        "arn:aws:ec2:eu-west-1:123456789012:customer-gateway/cgw-0123456789abcdef0",
    },
  },
);

export const hubPeerDevice =
  new NetworkManagerTransitGatewayConnectPeerAssociation(
    "network:hub-peer-device",
    {
      dependencies: { hub },
      config: {
        ...device,
        TransitGatewayConnectPeerArn:
          "arn:aws:ec2:eu-west-1:123456789012:transit-gateway-connect-peer/tgw-connect-peer-0123456789abcdef0",
      },
    },
  );

export const corePeerDevice = new NetworkManagerConnectPeerAssociation(
  "network:core-peer-device",
  { config: { ...device, ConnectPeerId: "connect-peer-0123456789abcdef0" } },
);
```

- A customer gateway or transit gateway Connect peer has one association. Its transit gateway must be [registered](#transit-gateway-registration) in the global network first. A customer gateway can also belong to a registered core network.
- If you add a `LinkId`, [associate the link](#link-association) with the device first.
- Nothing of an association can change. Deploy only checks that it exists, and doesn't detect another device or link.
- Name the registration and the link association in `dependencies`, as above. Deploy can't see this order from the IDs.

## Core network

A core network belongs to a global network, which can have one. The policy document sets its Regions and segments:

```ts [infra/network.ts]
import { NetworkManagerCoreNetwork } from "@notation/aws/resources/networkmanager";

export const core = new NetworkManagerCoreNetwork("network:core", {
  config: {
    GlobalNetworkId: network.outputRef("GlobalNetworkId"),
    Description: "Cloud WAN",
    PolicyDocument: JSON.stringify({
      version: "2021.12",
      "core-network-configuration": {
        "asn-ranges": ["64512-65534"],
        "edge-locations": [{ location: "eu-west-1" }],
      },
      segments: [{ name: "shared" }],
    }),
  },
});
```

**`PolicyDocument` is only the first policy.** Deploy refuses to add, change or remove it after the core network exists, and doesn't detect a change that someone else makes. To change the policy, create and execute a new version in AWS, and leave the document in your code as it is.

**A delete also deletes every version of the policy.** AWS refuses it while the core network has attachments.

## Prefix list association

The association gives a prefix list an alias, which the routing policies of the core network can use:

```ts [infra/network.ts]
import { NetworkManagerCoreNetworkPrefixListAssociation } from "@notation/aws/resources/networkmanager";

export const offices = new NetworkManagerCoreNetworkPrefixListAssociation(
  "network:offices",
  {
    config: {
      CoreNetworkId: core.outputRef("CoreNetworkId"),
      PrefixListArn:
        "arn:aws:ec2:us-west-2:123456789012:prefix-list/pl-0123456789abcdef0",
      PrefixListAlias: "offices",
    },
  },
);
```

Nothing of an association can change. Deploy fails if the prefix list is already associated with the core network. It doesn't detect an alias that someone else changed.

## Transit gateway peering

A peering connects a core network to a transit gateway in the same Region:

```ts [infra/network.ts]
import { NetworkManagerTransitGatewayPeering } from "@notation/aws/resources/networkmanager";

export const peering = new NetworkManagerTransitGatewayPeering(
  "network:peering",
  {
    config: {
      CoreNetworkId: core.outputRef("CoreNetworkId"),
      TransitGatewayArn:
        "arn:aws:ec2:eu-west-1:123456789012:transit-gateway/tgw-0123456789abcdef0",
    },
  },
);
```

The transit gateway and the edge of the core network need different ASNs. If AWS can't make the peering, deploy fails and the failed peering stays in the state. Remove it from your code and deploy to delete it.

## Connect peer

A Connect peer adds an appliance to a Connect attachment, which you create outside Notation. This peer uses a GRE tunnel:

```ts [infra/network.ts]
import { NetworkManagerConnectPeer } from "@notation/aws/resources/networkmanager";

export const appliance = new NetworkManagerConnectPeer("network:appliance", {
  config: {
    ConnectAttachmentId: "attachment-0123456789abcdef0",
    PeerAddress: "10.0.0.10",
    BgpOptions: { PeerAsn: 65010 },
    InsideCidrBlocks: ["169.254.10.0/29"],
  },
});
```

`CoreNetworkAddress` and `BgpOptions` are only for GRE. `SubnetArn` is only for a peer without a tunnel. Nothing of a peer can change.

## Routing policy label

A label puts an attachment in reach of the routing policies that the core network's policy has for that label:

```ts [infra/network.ts]
import { NetworkManagerAttachmentRoutingPolicyLabel } from "@notation/aws/resources/networkmanager";

export const label = new NetworkManagerAttachmentRoutingPolicyLabel(
  "network:label",
  {
    config: {
      CoreNetworkId: core.outputRef("CoreNetworkId"),
      AttachmentId: "attachment-0123456789abcdef0",
      RoutingPolicyLabel: "offices",
    },
  },
);
```

Deploy can change the label. **A change or a destroy can change the routes of the attachment**, because other routing policies apply, or none.

## Context store

A global network can have one context store:

```ts [infra/network.ts]
import { NetworkManagerContextStore } from "@notation/aws/resources/networkmanager";

export const context = new NetworkManagerContextStore("network:context", {
  config: {
    GlobalNetworkId: network.outputRef("GlobalNetworkId"),
    Description: "Network context",
  },
});
```

**A delete makes the context records in the store unavailable.** Disassociate all transit gateways from the store first. `Description` is required, because AWS doesn't document how to clear it.

## SSE connect

An SSE connect sends traffic through a security provider. The attachment links it to a transit gateway:

```ts [infra/network.ts]
import {
  NetworkManagerSseConnect,
  NetworkManagerSseConnectTransitGatewayAttachment,
} from "@notation/aws/resources/networkmanager";

export const security = new NetworkManagerSseConnect("network:security", {
  config: {
    Description: "Inspect office traffic",
    SseVendor: "example-vendor", // the name that AWS uses for your provider
    SseRegions: ["eu-west-1", "us-east-1"],
  },
});

export const securityAttachment =
  new NetworkManagerSseConnectTransitGatewayAttachment(
    "network:security-attachment",
    {
      config: {
        SseConnectId: security.outputRef("SseConnectId"),
        TransitGatewayArn:
          "arn:aws:ec2:eu-west-1:123456789012:transit-gateway/tgw-0123456789abcdef0",
      },
    },
  );
```

- `SseRegions` has 2 to 30 Regions, and the provider must be available in each. Deploy can't detect a change that someone else makes to the list.
- `SseVendor` and `SseLicenseModel` can't change. The license model is `"BRING_YOUR_OWN_LICENSE"` if you leave it out, or `"AWS_MARKETPLACE"`.
- The owner of a transit gateway in another account has to accept the attachment. Deploy doesn't wait for that.
- A delete of the SSE connect doesn't end your subscription with the provider. Remove the routes to an attachment before you delete the attachment.

## Network scope

AWS Ops Agent for networking analyzes your networks. A network scope says in which accounts and regions it does that:

```ts [infra/network.ts]
import { NetworkManagerNetworkScope } from "@notation/aws/resources/networkmanager";

export const europe = new NetworkManagerNetworkScope("network:europe", {
  config: {
    Name: "europe",
    AccessMode: "ACCOUNTS",
    NetworkScopeRegions: ["eu-west-1", "eu-central-1"],
  },
});
```

`AccessMode` can't change. With `"ORGANIZATIONS"`, the scope takes accounts of your organization, and you must deploy to its management account or to the delegated administrator for Network Manager. Notation doesn't manage the accounts of a scope, so add them in AWS. After a destroy, the agent no longer analyzes the scope. Your networks stay as they are.

## Permissions

Deploy needs the `networkmanager` permissions to create, read, update and delete each resource that you declare, such as `CreateCoreNetwork`, `GetCoreNetwork`, `UpdateCoreNetwork` and `DeleteCoreNetwork`. These are the exceptions and additions:

| Resource                             | Permissions                                                                                                                                                                               |
| :----------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global network                       | `DescribeGlobalNetworks` to read                                                                                                                                                          |
| Site, link, device, connection       | `GetSites`, `GetLinks`, `GetDevices`, `GetConnections` to read                                                                                                                            |
| Prefix list association              | `ListCoreNetworkPrefixListAssociations` to read, and no update permission                                                                                                                 |
| Transit gateway peering              | `DeletePeering` to delete, and no update permission. Also `ec2:CreateTransitGatewayPolicyTable`, `ec2:AcceptTransitGatewayPeeringAttachment` and `ec2:AssociateTransitGatewayPolicyTable` |
| Connect peer, SSE connect attachment | No update permission                                                                                                                                                                      |
| Link association | `AssociateLink`, `GetLinkAssociations` and `DisassociateLink` |
| Transit gateway registration | `RegisterTransitGateway`, `GetTransitGatewayRegistrations` and `DeregisterTransitGateway` |
| Customer gateway association | `AssociateCustomerGateway`, `GetCustomerGatewayAssociations` and `DisassociateCustomerGateway` |
| Transit gateway Connect peer association | `AssociateTransitGatewayConnectPeer`, `GetTransitGatewayConnectPeerAssociations` and `DisassociateTransitGatewayConnectPeer` |
| Connect peer association | `AssociateConnectPeer`, `GetConnectPeerAssociations` and `DisassociateConnectPeer` |
| Routing policy label | `PutAttachmentRoutingPolicyLabel`, `ListAttachmentRoutingPolicyAssociations` and `RemoveAttachmentRoutingPolicyLabel` |
| Every resource with `Tags`           | `TagResource`, `UntagResource` and `ListTagsForResource`                                                                                                                                  |
