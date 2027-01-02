# Amazon EC2 networking

A VPC is a private network in an AWS region. Notation manages a VPC and the parts that connect and protect it. It doesn't manage EC2 instances.

The classes in this table are for most networks. Notation also has [classes for gateways, routing, backups and more](#untested-resources), which are **Untested**.

| Class | Manages |
| :--- | :--- |
| [`EC2Vpc`](#vpc) | A private network with a range of IP addresses |
| [`EC2Subnet`](#subnet) | A part of the VPC's range, in one Availability Zone |
| [`EC2InternetGateway`](#internet-gateway) | The connection between a VPC and the internet |
| [`EC2RouteTable`](#route-table) | A set of routes that subnets can share |
| [`EC2Route`](#route) | Where traffic for a range of addresses goes |
| [`EC2RouteTableAssociation`](#route-table-association) | Which route table a subnet uses |
| [`EC2SecurityGroup`](#security-group) | A firewall for the resources that use it |
| [`EC2SecurityGroupRule`](#security-group-rule) | Traffic that a security group allows |

EC2 is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ec2")
```

## Declare a network

This network has a public subnet, whose traffic to the internet goes through an internet gateway. The security group lets anyone connect with HTTPS:

```ts [infra/network.ts]
import {
  EC2InternetGateway,
  EC2Route,
  EC2RouteTable,
  EC2RouteTableAssociation,
  EC2SecurityGroup,
  EC2SecurityGroupRule,
  EC2Subnet,
  EC2Vpc,
} from "@notation/aws/resources/ec2";

const vpc = new EC2Vpc("shop-vpc", {
  config: { CidrBlock: "10.0.0.0/16", Tags: { Name: "shop" } },
});
const VpcId = vpc.outputRef("VpcId");

const subnet = new EC2Subnet("shop-public", {
  config: { VpcId, CidrBlock: "10.0.1.0/24" },
});

const gateway = new EC2InternetGateway("shop-gateway", { config: { VpcId } });

const routes = new EC2RouteTable("shop-routes", { config: { VpcId } });

export const internet = new EC2Route("shop-internet", {
  config: {
    RouteTableId: routes.outputRef("RouteTableId"),
    Destination: "0.0.0.0/0",
    GatewayId: gateway.outputRef("InternetGatewayId"),
  },
});

export const publicRoutes = new EC2RouteTableAssociation("shop-public-routes", {
  config: {
    SubnetId: subnet.outputRef("SubnetId"),
    RouteTableId: routes.outputRef("RouteTableId"),
  },
});

export const web = new EC2SecurityGroup("shop-web", {
  config: { VpcId, Description: "Web servers of the shop" },
});

export const https = new EC2SecurityGroupRule("shop-web-https", {
  config: {
    GroupId: web.outputRef("GroupId"),
    IpProtocol: "tcp",
    FromPort: 443,
    ToPort: 443,
    CidrIpv4: "0.0.0.0/0",
  },
});
```

These resources are free. AWS charges for some things that you can put in them, such as public IPv4 addresses and NAT gateways.

## Changes and deletes

**Changing a fixed parameter replaces the resource and everything in it.** For example, a new `CidrBlock` for the VPC deletes its subnets, route tables, gateway and security groups, and then creates them again. The network is down meanwhile. The [reference](#reference) marks these parameters as fixed.

EC2 refuses to delete a VPC, subnet or security group that is still in use, such as by an instance. The deploy then stops, so remove what uses it first.

**Deploy never takes over an existing resource.** It fails if the route, the rule or the subnet's route table already exists. If a deploy is interrupted while it creates a VPC, subnet, gateway, route table or rule, the next deploy can't find it and may create another. It prints a warning, so look for the first one in EC2.

## Reference

Every class except `EC2Route` and `EC2RouteTableAssociation` also takes `Tags`. A tag with the key `Name` is the name that the AWS console shows.

### VPC

The output is `VpcId`.

| Parameter | Description |
| :--- | :--- |
| `CidrBlock` | Fixed. An IPv4 range from `/16` to `/28` |
| `InstanceTenancy` | Fixed. `"default"` or `"dedicated"`, which costs more |
| `EnableDnsSupport` | Whether Amazon's DNS server answers in the VPC. Default `true` |
| `EnableDnsHostnames` | Whether instances get DNS hostnames. Needs `EnableDnsSupport`. Default `false` |
| `EnableNetworkAddressUsageMetrics` | Whether CloudWatch gets metrics of the addresses in use. Default `false` |
| `AmazonProvidedIpv6CidrBlock` | Fixed. `true` asks Amazon for an IPv6 range. The range isn't an output |
| `Ipv6CidrBlock`, `Ipv6Pool`, `Ipv6CidrBlockNetworkBorderGroup` | Fixed. An IPv6 range of your own |
| `Ipv4IpamPoolId`, `Ipv4NetmaskLength`, `Ipv6IpamPoolId`, `Ipv6NetmaskLength` | Fixed. Ranges from an IPAM pool |

EC2 creates a default security group, network ACL and route table with the VPC, and deletes them with it. Notation doesn't manage them, and neither DHCP options nor encryption controls.

### Subnet

The output is `SubnetId`.

| Parameter | Description |
| :--- | :--- |
| `VpcId` | Required and fixed |
| `CidrBlock` | Fixed. An IPv4 range within that of the VPC |
| `AvailabilityZone`, `AvailabilityZoneId` | Fixed. Set at most one. EC2 chooses a zone if you leave out both |
| `Ipv6CidrBlock` | Fixed. An IPv6 range within that of the VPC |
| `Ipv4IpamPoolId`, `Ipv4NetmaskLength`, `Ipv6IpamPoolId`, `Ipv6NetmaskLength` | Fixed. Ranges from an IPAM pool |
| `MapPublicIpOnLaunch` | Whether instances get a public IPv4 address. Default `false` |
| `AssignIpv6AddressOnCreation` | Whether network interfaces get an IPv6 address. Default `false` |
| `EnableDns64` | Whether DNS returns IPv6 addresses for services that only have IPv4. Default `false` |
| `PrivateDnsHostnameTypeOnLaunch` | `"ip-name"` or `"resource-name"`. Default `"ip-name"` |
| `EnableResourceNameDnsARecordOnLaunch`, `EnableResourceNameDnsAAAARecordOnLaunch` | Whether DNS answers for the resource names of instances. Default `false` |

Notation can't manage subnets with only IPv6, or those on an Outpost.

### Internet gateway

The output is `InternetGatewayId`. `VpcId` is the VPC that the gateway is attached to. Deploy attaches, moves and detaches the gateway in place. A VPC can have one internet gateway.

### Route table

The output is `RouteTableId`. `VpcId` is required and fixed.

### Route

| Parameter | Description |
| :--- | :--- |
| `RouteTableId` | Required and fixed |
| `Destination` | Required and fixed. An IPv4 range, an IPv6 range or the ID of a prefix list, such as `pl-1a2b3c4d` |
| `GatewayId` | An internet gateway or a virtual private gateway |
| `NatGatewayId`, `InstanceId`, `NetworkInterfaceId`, `TransitGatewayId`, `VpcPeeringConnectionId`, `EgressOnlyInternetGatewayId`, `CarrierGatewayId`, `LocalGatewayId`, `CoreNetworkArn`, `OdbNetworkArn` | Other targets |

A route needs exactly one target, and deploy changes it in place. A VPC endpoint can't be a target.

Write a range as EC2 stores it, without bits after the prefix. Plan refuses `10.0.0.7/16` and names `10.0.0.0/16`.

### Route table association

| Parameter | Description |
| :--- | :--- |
| `SubnetId` | Required and fixed |
| `RouteTableId` | Required. Deploy changes it in place |

A subnet without an association uses the main route table of its VPC, also after you delete the association. The output `AssociationId` changes with the route table. Notation can't associate a gateway with a route table.

### Security group

The output is `GroupId`. Deploy generates the group's name.

| Parameter | Description |
| :--- | :--- |
| `Description` | Required and fixed. Up to 255 characters |
| `VpcId` | Fixed. Default: the default VPC of the region |

**EC2 gives each new group a rule that allows all outbound traffic.** Notation doesn't manage or remove this rule. To limit outbound traffic, delete the rule in EC2 after the first deploy.

A change of `Description` creates a new group before it deletes the old one. Its rules are deleted from the old group and created in the new one, so traffic can be blocked for a moment.

### Security group rule

| Parameter | Description |
| :--- | :--- |
| `GroupId` | Required and fixed |
| `IsEgress` | Fixed. `true` for outbound traffic. Default `false` |
| `IpProtocol` | Required. `"tcp"`, `"udp"`, `"icmp"`, `"icmpv6"`, the number of another protocol, or `"-1"` for all |
| `FromPort`, `ToPort` | The ports, or the ICMP type and code. Required for the four named protocols, and refused for others |
| `CidrIpv4`, `CidrIpv6`, `PrefixListId`, `ReferencedGroupId` | Who can connect, or where traffic can go. Set exactly one |
| `Description` | Up to 255 characters |

Deploy changes a rule in place, but refuses a change from one kind of source to another, such as from `CidrIpv4` to `ReferencedGroupId`. Declare the new rule with another ID instead.

### Permissions

Deploy needs these permissions of `ec2`, and `CreateTags` and `DeleteTags` for tags:

| Class | Permissions |
| :--- | :--- |
| `EC2Vpc` | `CreateVpc`, `DescribeVpcs`, `DescribeVpcAttribute`, `ModifyVpcAttribute`, `DeleteVpc` |
| `EC2Subnet` | `CreateSubnet`, `DescribeSubnets`, `ModifySubnetAttribute`, `DeleteSubnet` |
| `EC2InternetGateway` | `CreateInternetGateway`, `DescribeInternetGateways`, `AttachInternetGateway`, `DetachInternetGateway`, `DeleteInternetGateway` |
| `EC2RouteTable` | `CreateRouteTable`, `DescribeRouteTables`, `DeleteRouteTable` |
| `EC2Route` | `CreateRoute`, `DescribeRouteTables`, `ReplaceRoute`, `DeleteRoute` |
| `EC2RouteTableAssociation` | `AssociateRouteTable`, `DescribeRouteTables`, `ReplaceRouteTableAssociation`, `DisassociateRouteTable` |
| `EC2SecurityGroup` | `CreateSecurityGroup`, `DescribeSecurityGroups`, `DeleteSecurityGroup` |
| `EC2SecurityGroupRule` | `AuthorizeSecurityGroupIngress`, `AuthorizeSecurityGroupEgress`, `DescribeSecurityGroupRules`, `ModifySecurityGroupRules`, `RevokeSecurityGroupIngress`, `RevokeSecurityGroupEgress` |

## Untested resources

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `EC2DhcpOptions` | The DNS servers and domain name that instances get | **Untested** |
| `EC2NetworkAcl` | A firewall for whole subnets | **Untested** |
| `EC2InstanceConnectEndpoint` | Access to instances without a public address | **Untested** |
| `EC2VpcBlockPublicAccessExclusion` | A subnet that can use the internet although the region blocks it | **Untested** |
| `EC2VpcEndpointConnectionNotification` | Messages to an SNS topic about the connections of an endpoint | **Untested** |
| `EC2VpcPeeringConnection` | A private connection between two VPCs | **Untested** |
| `EC2CarrierGateway` | The gateway of a VPC in a Wavelength Zone | **Untested** |
| `EC2VpnGateway` | The AWS side of a VPN connection | **Untested** |
| `EC2VpnConcentrator` | A transit gateway attachment for the VPNs of many sites | **Untested** |
| `EC2RouteServer` | A server that learns routes over BGP | **Untested** |
| `EC2RouteServerEndpoint` | The address of a route server in a subnet | **Untested** |
| `EC2RouteServerPeer` | A BGP session between an endpoint and an appliance | **Untested** |
| `EC2SecondaryNetworkAcl` | A firewall for secondary subnets | **Untested** |
| `EC2SecondaryNetworkAclAssociation` | Which network ACL a secondary subnet uses | **Untested** |
| `EC2VirtualEdgeNetworkRouteServerPeer` | A BGP session in a secondary subnet | **Untested** |
| `EC2TransitGatewayRouteTable` | A route table of a transit gateway | **Untested** |
| `EC2TransitGatewayPrefixListReference` | A route for all ranges in a prefix list | **Untested** |
| `EC2TransitGatewayRouteTableAnnouncement` | The announcement of a route table to a peer | **Untested** |
| `EC2TransitGatewayPolicyTable` | A set of rules that choose a route table | **Untested** |
| `EC2TransitGatewayPolicyTableEntry` | A rule in a policy table | **Untested** |
| `EC2TransitGatewayPeeringAttachment` | A connection to another transit gateway | **Untested** |
| `EC2TransitGatewayConnect` | An attachment for appliances that use GRE | **Untested** |
| `EC2TransitGatewayConnectPeer` | A GRE tunnel to an appliance | **Untested** |
| `EC2TransitGatewayMulticastDomain` | A multicast network on a transit gateway | **Untested** |
| `EC2TransitGatewayMeteringPolicy` | How the use of a transit gateway is metered | **Untested** |
| `EC2KeyPair` | A public key for access to new instances | **Untested** |
| `EC2Snapshot` | A backup of an EBS volume | **Untested** |
| `EC2ImageUsageReport` | A report of how a machine image is used | **Untested** |
| `EC2PublicIpv4Pool` | A pool for your own public IPv4 addresses | **Untested** |
| `EC2NetworkInsightsPath` | A path for Reachability Analyzer to test | **Untested** |
| `EC2NetworkInsightsAccessScope` | The traffic for Network Access Analyzer to look for | **Untested** |

Import them from `@notation/aws/resources/ec2`, like the classes above. These rules apply to all of them:

- **Most parameters are fixed.** The sections below name the ones that can change. To change a fixed parameter, declare a resource with a new ID. Deploy doesn't notice if somebody changes a fixed parameter outside deploy.
- **`Tags` can change**, except on the three classes without tags: `EC2VpcEndpointConnectionNotification`, `EC2TransitGatewayPrefixListReference` and `EC2TransitGatewayPolicyTableEntry`.
- **Deploy waits** until AWS has created, changed or deleted the resource, if AWS reports its state.
- **Some of them cost money** while they exist, such as transit gateway attachments, route server endpoints and VPN concentrators. Check the prices of AWS first.

Notation doesn't manage transit gateways, secondary networks, managed prefix lists, VPC endpoints or EBS volumes. Create them outside Notation and use their IDs in your code.

### DHCP options and network ACL

This declares DNS settings and a network ACL for the VPC of the shop:

```ts [infra/network.ts]
import { EC2DhcpOptions, EC2NetworkAcl } from "@notation/aws/resources/ec2";

export const dns = new EC2DhcpOptions("shop-dns", {
  config: {
    DhcpConfigurations: [
      { Key: "domain-name", Values: ["shop.internal"] },
      { Key: "domain-name-servers", Values: ["AmazonProvidedDNS"] },
    ],
  },
});

export const acl = new EC2NetworkAcl("shop-acl", { config: { VpcId } });
```

Notation can't yet use either of them for a VPC or subnet. Associate the DHCP options with the VPC, and the network ACL with its subnets, outside Notation. Undo this before you destroy them.

**A new network ACL denies all traffic.** Notation doesn't manage its rules, so add them before you associate a subnet.

### Instance Connect endpoint

This lets you connect to instances in the VPC without a public address:

```ts [infra/network.ts]
import { EC2InstanceConnectEndpoint } from "@notation/aws/resources/ec2";

export const access = new EC2InstanceConnectEndpoint("shop-access", {
  config: {
    SubnetId: subnet.outputRef("SubnetId"),
    SecurityGroupIds: [web.outputRef("GroupId")],
    IpAddressType: "ipv4",
    PreserveClientIp: false,
  },
});
```

All four parameters are required, and only `SubnetId` is fixed. `PreserveClientIp: true` needs the address type `"ipv4"`. A VPC can have one endpoint.

### Public access exclusion

`EC2VpcBlockPublicAccessExclusion` takes `SubnetId`, which is fixed, and `InternetGatewayExclusionMode`, which can change. The mode is `"allow-bidirectional"` or `"allow-egress"`. Notation can't exclude a whole VPC. **After a delete, the subnet loses the internet access that the exclusion allowed.**

### Endpoint connection notification

`EC2VpcEndpointConnectionNotification` takes exactly one of `VpcEndpointId` and `ServiceId`, which are fixed. `ConnectionNotificationArn`, the ARN of an SNS topic, and `ConnectionEvents`, such as `["Accept", "Reject"]`, can change.

### VPC peering connection

This asks for a connection from the VPC of the shop to another VPC:

```ts [infra/network.ts]
import { EC2VpcPeeringConnection } from "@notation/aws/resources/ec2";

export const peering = new EC2VpcPeeringConnection("shop-to-billing", {
  config: {
    VpcId,
    PeerVpcId: "vpc-0a1b2c3d4e5f67890",
    RequesterPeeringConnectionOptions: {},
  },
});
```

**Deploy only sends the request.** The owner of the other VPC has to accept it within 7 days, also if both VPCs are in your account. Deploy doesn't wait for this, and doesn't report a request that failed, was rejected or has expired. Check the status in AWS, and then add routes on both sides.

A connection that AWS lists as `deleted` counts as missing, but a request that failed, was rejected or has expired still counts as existing. Destroy waits until the connection is gone.

Set `PeerOwnerId` and `PeerRegion` for a VPC in another account or region. `RequesterPeeringConnectionOptions` is required, but can be empty. It takes `AllowMultipathResilience` and `MultipathResilienceMode`, and AWS only accepts a change of it once the connection is active. Notation doesn't manage DNS resolution between the VPCs or the options of the other side.

### Gateways

- `EC2CarrierGateway` takes the `VpcId` of a VPC with a subnet in a Wavelength Zone.
- `EC2VpnGateway` takes `Type: "ipsec.1"`, and optionally `AmazonSideAsn` and `AvailabilityZone`. Attach it to a VPC outside Notation, and detach it before you destroy it.
- `EC2VpnConcentrator` takes `Type: "ipsec.1"` and `TransitGatewayId`.

### Route server

A route server learns routes from network appliances over BGP. It needs an endpoint in a subnet, and a peer for each appliance:

```ts [infra/routing.ts]
import {
  EC2RouteServer,
  EC2RouteServerEndpoint,
  EC2RouteServerPeer,
} from "@notation/aws/resources/ec2";

const server = new EC2RouteServer("shop-routing", {
  config: {
    AmazonSideAsn: 64512,
    PersistRoutes: "enable",
    PersistRoutesDuration: 1,
    SnsNotificationsEnabled: false,
  },
});

const endpoint = new EC2RouteServerEndpoint("shop-routing-endpoint", {
  config: {
    RouteServerId: server.outputRef("RouteServerId"),
    SubnetId: subnet.outputRef("SubnetId"),
  },
});

export const firewall = new EC2RouteServerPeer("shop-firewall", {
  config: {
    RouteServerEndpointId: endpoint.outputRef("RouteServerEndpointId"),
    PeerAddress: "10.0.1.10",
    BgpOptions: { PeerAsn: 65001, PeerLivenessDetection: "bgp-keepalive" },
  },
});
```

On `EC2RouteServer`, everything except `AmazonSideAsn` can change. `PersistRoutes` and `PersistRoutesDuration` are both required, because AWS doesn't document how to clear the duration. **AWS might refuse a duration together with `PersistRoutes: "disable"`.** Deploy doesn't notice if `PersistRoutes` is changed outside deploy.

Associate the route server with a VPC, and turn on propagation to its route tables, outside Notation.

### Secondary networks

- `EC2SecondaryNetworkAcl` takes `SecondaryNetworkId`, and optionally `AddressType`. Notation doesn't manage its rules.
- `EC2SecondaryNetworkAclAssociation` takes `SecondaryNetworkAclId` and `SecondarySubnetId`.
- `EC2VirtualEdgeNetworkRouteServerPeer` takes `SecondarySubnetId`, `AmazonSideAsn` and `BgpOptions`, and optionally `Ipv4PeerAddressRange`, `Ipv6PeerAddressRange` and `RouteServerEndpoint`.

### Transit gateway routing

This sends the traffic for a prefix list to an attachment:

```ts [infra/transit.ts]
import {
  EC2TransitGatewayPrefixListReference,
  EC2TransitGatewayRouteTable,
} from "@notation/aws/resources/ec2";

const table = new EC2TransitGatewayRouteTable("offices", {
  config: { TransitGatewayId: "tgw-0a1b2c3d4e5f67890" },
});

export const offices = new EC2TransitGatewayPrefixListReference("offices-vpn", {
  config: {
    TransitGatewayRouteTableId: table.outputRef("TransitGatewayRouteTableId"),
    PrefixListId: "pl-0a1b2c3d4e5f67890",
    TransitGatewayAttachmentId: "tgw-attach-0a1b2c3d4e5f67890",
  },
});
```

- **Prefix list reference:** `TransitGatewayAttachmentId` is required and can change. Deploy doesn't notice if it is changed outside deploy. `Blackhole` can change too, and drops the traffic. AWS doesn't document whether it accepts `Blackhole: true` together with an attachment.
- **Route table announcement:** takes `TransitGatewayRouteTableId` and `PeeringAttachmentId`.
- **Policy table:** takes `TransitGatewayId`.
- **Policy table entry:** `TransitGatewayPolicyTableId` and `PolicyRuleNumber`, such as `"10"`, are fixed. `PolicyRule` and `TargetRouteTableId` can change. If each deploy plans the same change of `PolicyRule`, AWS has filled in members that you left out, so add them to your code.

Deploy fails if the prefix list reference or the policy table entry already exists.

### Transit gateway attachments

- **Peering attachment:** takes `TransitGatewayId`, `PeerTransitGatewayId`, `PeerAccountId` and `PeerRegion`. The owner of the peer has to accept it, and deploy doesn't wait for this. Notation doesn't manage its `Options`, such as dynamic routing.
- **Connect attachment:** takes `TransportTransitGatewayAttachmentId` and `Options: { Protocol: "gre" }`. The output is `TransitGatewayAttachmentId`.
- **Connect peer:** takes `TransitGatewayAttachmentId`, `PeerAddress` and `InsideCidrBlocks`, and optionally `TransitGatewayAddress` and `BgpOptions`.
- **Multicast domain:** takes `TransitGatewayId`, and optionally `Options`.
- **Metering policy:** takes `TransitGatewayId`, and optionally `MiddleboxAttachmentIds`. Both are fixed. A transit gateway can have one metering policy.

### Key pair

This adds your public key to EC2:

```ts [infra/access.ts]
import { EC2KeyPair } from "@notation/aws/resources/ec2";

export const laptop = new EC2KeyPair("laptop", {
  config: {
    KeyName: "shop-laptop",
    PublicKeyMaterial: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... me@laptop",
  },
});
```

**Set only the public key.** Notation can't ask EC2 to generate a key pair, because the private key would then be in the state. A delete doesn't remove the key from instances that already have it.

### Snapshot

This makes a backup of an EBS volume:

```ts [infra/backup.ts]
import { EC2Snapshot } from "@notation/aws/resources/ec2";

export const beforeMigration = new EC2Snapshot("orders-before-migration", {
  config: {
    VolumeId: "vol-0a1b2c3d4e5f67890",
    Description: "Orders before the migration",
  },
});
```

**If you destroy the snapshot or remove it from your code, the backup is deleted.** You can only restore it if a retention rule of the Recycle Bin covers it. Deploy makes the snapshot once, and waits until it is complete, which can take long for a large volume. Notation doesn't manage who can use the snapshot or its storage tier.

### Image usage report

`EC2ImageUsageReport` takes `ImageId` and `ResourceTypes`, such as `[{ ResourceType: "ec2:Instance" }]`, and optionally `AccountIds`. AWS deletes a report after 30 days, and the next deploy then makes a new one. Remove the report from your code when you no longer need it.

### Public IPv4 pool

The pool of `EC2PublicIpv4Pool` is empty. Add your address ranges outside Notation, and remove them before you destroy the pool. `NetworkBorderGroup` is optional. Deploy doesn't send it when it deletes the pool, so if AWS refuses the delete, delete the pool in AWS.

### Network analysis

- `EC2NetworkInsightsPath` takes `Source` and `Protocol`, and optionally `Destination`, `SourceIp`, `DestinationIp`, `DestinationPort`, `FilterAtSource` and `FilterAtDestination`.
- `EC2NetworkInsightsAccessScope` takes `MatchPaths` and `ExcludePaths`.

Deploy doesn't run an analysis. Start it in AWS.

### Permissions of untested resources

Deploy needs the permissions of `ec2` to create, describe and delete each resource, such as `CreateVpnGateway`, `DescribeVpnGateways` and `DeleteVpnGateway`, and `CreateTags` and `DeleteTags` for tags. These are the exceptions and additions:

| Class | Permissions |
| :--- | :--- |
| `EC2KeyPair` | `ImportKeyPair` instead of `CreateKeyPair` |
| `EC2TransitGatewayPrefixListReference` | `GetTransitGatewayPrefixListReferences` to read, and `ModifyTransitGatewayPrefixListReference` |
| `EC2TransitGatewayPolicyTableEntry` | `GetTransitGatewayPolicyTableEntries` to read, and `ModifyTransitGatewayPolicyTableEntry` |
| `EC2InstanceConnectEndpoint` | `ModifyInstanceConnectEndpoint` |
| `EC2RouteServer` | `ModifyRouteServer` |
| `EC2VpcBlockPublicAccessExclusion` | `ModifyVpcBlockPublicAccessExclusion` |
| `EC2VpcEndpointConnectionNotification` | `ModifyVpcEndpointConnectionNotification`, and `DeleteVpcEndpointConnectionNotifications` to delete |
| `EC2VpcPeeringConnection` | `ModifyVpcPeeringConnectionOptions` |
