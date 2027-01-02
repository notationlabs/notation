# Amazon EC2 networking

A VPC is a private network in an AWS region. Notation manages a VPC and the parts that connect and protect it. It doesn't manage EC2 instances.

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

These classes manage less common parts of EC2, and are [Untested](#untested-resources):

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EC2TrafficMirrorTarget`](#traffic-mirroring) | Where copies of network packets go | **Untested** |
| [`EC2TrafficMirrorFilterRule`](#traffic-mirroring) | Which packets a traffic mirror filter copies | **Untested** |
| [`EC2TrafficMirrorSession`](#traffic-mirroring) | The copying of packets from a network interface to a target | **Untested** |
| [`EC2NetworkInterfacePermission`](#network-interface-permission) | The right of another account or service to use a network interface | **Untested** |
| [`EC2CapacityReservationFleet`](#capacity-reservation-fleet) | Reserved capacity across several instance types | **Untested** |
| [`EC2MetricCategory`](#metric-category) | A named set of metrics | **Untested** |
| [`EC2SecondaryNetwork`](#secondary-network) | A network for RDMA or for a virtual edge | **Untested** |
| [`EC2SecondarySubnet`](#secondary-network) | A part of a secondary network | **Untested** |
| [`EC2VirtualEdgeNetworkGateway`](#virtual-edge-network-gateway) | The gateway of a secondary network | **Untested** |
| [`EC2VirtualEdgeNetworkGatewayRouteTable`](#virtual-edge-network-gateway) | A route table of that gateway | **Untested** |
| [`EC2VirtualEdgeNetworkGatewayRouteTableAssociation`](#virtual-edge-network-gateway) | Which of those route tables a secondary subnet uses | **Untested** |
| [`EC2LocalGatewayRouteTable`](#local-gateway) | A route table of an Outpost's local gateway | **Untested** |
| [`EC2LocalGatewayRouteTableVpcAssociation`](#local-gateway) | Which VPC uses a local gateway route table | **Untested** |
| [`EC2LocalGatewayVirtualInterfaceGroup`](#local-gateway) | A group of virtual interfaces | **Untested** |
| [`EC2LocalGatewayVirtualInterface`](#local-gateway) | A connection from an Outpost to a network on premises | **Untested** |
| [`EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation`](#local-gateway) | Which interface group a local gateway route table uses | **Untested** |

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

Every class in this section except `EC2Route` and `EC2RouteTableAssociation` also takes `Tags`. A tag with the key `Name` is the name that the AWS console shows.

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

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them, and update the parameters that aren't fixed.

A **fixed** parameter can't change after the resource is created. Deploy can't see a change that someone made to it outside your code.

AWS assigns the ID of each of these resources. If a deploy is interrupted during a create, the next deploy can't find the resource and may create another, so look for the first one in EC2.

Every class except `EC2NetworkInterfacePermission` takes `Tags`, which you can change in place. The output is the ID of the resource, such as `TrafficMirrorTargetId`.

### Traffic mirroring

Traffic mirroring copies the packets of a network interface to a target, such as an intrusion detection system. This session copies HTTPS requests to a Network Load Balancer. Notation has no class for the filter yet, so create it with another tool:

```ts [infra/mirror.ts]
import {
  EC2TrafficMirrorFilterRule,
  EC2TrafficMirrorSession,
  EC2TrafficMirrorTarget,
} from "@notation/aws/resources/ec2";

const TrafficMirrorFilterId = "tmf-0123456789abcdef0";

const target = new EC2TrafficMirrorTarget("inspection", {
  config: {
    NetworkLoadBalancerArn:
      "arn:aws:elasticloadbalancing:eu-west-2:123456789012:loadbalancer/net/inspection/0123456789abcdef",
  },
});

export const https = new EC2TrafficMirrorFilterRule("https", {
  config: {
    TrafficMirrorFilterId,
    TrafficDirection: "ingress",
    RuleNumber: 100,
    RuleAction: "accept",
    Protocol: 6,
    SourceCidrBlock: "0.0.0.0/0",
    SourcePortRange: { FromPort: 0, ToPort: 65535 },
    DestinationCidrBlock: "10.0.0.0/16",
    DestinationPortRange: { FromPort: 443, ToPort: 443 },
    Description: "HTTPS",
  },
});

export const session = new EC2TrafficMirrorSession("web", {
  config: {
    NetworkInterfaceId: "eni-0123456789abcdef0",
    TrafficMirrorTargetId: target.outputRef("TrafficMirrorTargetId"),
    TrafficMirrorFilterId,
    SessionNumber: 1,
    PacketLength: 1500,
    VirtualNetworkId: 4242,
    Description: "Web server",
  },
});
```

**`EC2TrafficMirrorTarget`** takes the place that gets the packets: `NetworkInterfaceId`, `NetworkLoadBalancerArn` or `GatewayLoadBalancerEndpointId`. These and `Description` are fixed. Delete the sessions that use a target before the target.

**`EC2TrafficMirrorFilterRule`** requires every parameter in the example. Only `TrafficMirrorFilterId` is fixed. `Protocol` is a protocol number, such as `6` for TCP or `17` for UDP. EC2 checks the rules of a direction from the lowest `RuleNumber`, and the first match decides.

**`EC2TrafficMirrorSession`** requires every parameter in the example. Only `NetworkInterfaceId` is fixed. `PacketLength` is the number of bytes to copy from each packet. If an interface has several sessions, EC2 uses the one with the lowest `SessionNumber` that matches.

AWS has defaults for the port ranges, `Protocol`, `PacketLength`, `VirtualNetworkId` and `Description`. Notation requires them, because it can't return them to the default in an update. So a rule can't cover a protocol without ports, such as ICMP.

### Network interface permission

This lets another AWS account attach a network interface to its instances:

```ts [infra/permission.ts]
import { EC2NetworkInterfacePermission } from "@notation/aws/resources/ec2";

export const partner = new EC2NetworkInterfacePermission("partner", {
  config: {
    NetworkInterfaceId: "eni-0123456789abcdef0",
    AwsAccountId: "123456789012",
    Permission: "INSTANCE-ATTACH",
  },
});
```

`NetworkInterfaceId` and `Permission` are required. `Permission` is `"INSTANCE-ATTACH"` or `"EIP-ASSOCIATE"`. Set `AwsAccountId` or `AwsService` to say who gets it. All parameters are fixed.

Deploy never forces a delete. AWS can refuse to revoke the permission while the interface is attached to an instance, so detach it first.

### Capacity reservation fleet

**You pay for the reserved capacity, also when no instance uses it.** This fleet reserves 10 units until the end of June:

```ts [infra/capacity.ts]
import { EC2CapacityReservationFleet } from "@notation/aws/resources/ec2";

export const launch = new EC2CapacityReservationFleet("launch", {
  config: {
    InstanceTypeSpecifications: [
      {
        InstanceType: "m5.large",
        InstancePlatform: "Linux/UNIX",
        AvailabilityZone: "eu-west-2a",
        Weight: 1,
        Priority: 1,
      },
    ],
    TotalTargetCapacity: 10,
    EndDate: new Date("2027-06-30T23:00:00Z"),
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `TotalTargetCapacity` | Required. The number of capacity units to reserve |
| `EndDate` | Required. When the fleet expires. Notation can't manage a fleet without an end date |
| `InstanceTypeSpecifications` | Fixed. The instance types to reserve, and how many units each counts for |
| `AllocationStrategy` | Fixed. How EC2 chooses among the instance types |
| `InstanceMatchCriteria` | Fixed. `"open"` |
| `Tenancy` | Fixed. `"default"` |

AWS reserves `InstanceRequirements`, and the fleet's own `AvailabilityZone` and `AvailabilityZoneId`, for internal use, so leave them out.

**Destroying the fleet cancels its reservations.** Running instances continue in shared capacity. A change of `TotalTargetCapacity` can also cancel some of them.

Deploy treats an expired or cancelled fleet as deleted and creates a new one, which costs money again. Remove the fleet from your code when you no longer need it. Deploy doesn't wait for a fleet that is only partly fulfilled.

### Metric category

`Metrics` is required. It lists the names of the metrics in the category, and deploy changes it in place:

```ts [infra/metrics.ts]
import { EC2MetricCategory } from "@notation/aws/resources/ec2";

export const network = new EC2MetricCategory("network", {
  config: { Metrics: ["NetworkIn", "NetworkOut"] },
});
```

The list can't become empty, because the AWS client doesn't send an empty list. Destroy the category instead.

### Secondary network

A secondary network is separate from your VPCs. Deploy waits until the network and its subnets are ready, and until they are deleted:

```ts [infra/secondary.ts]
import {
  EC2SecondaryNetwork,
  EC2SecondarySubnet,
} from "@notation/aws/resources/ec2";

const network = new EC2SecondaryNetwork("training", {
  config: { NetworkType: "rdma", Ipv4CidrBlock: "10.1.0.0/16" },
});

export const subnet = new EC2SecondarySubnet("training-a", {
  config: {
    SecondaryNetworkId: network.outputRef("SecondaryNetworkId"),
    Ipv4CidrBlock: "10.1.0.0/24",
    AvailabilityZone: "eu-west-2a",
  },
});
```

**`EC2SecondaryNetwork`** requires `NetworkType`, which is `"rdma"` or `"virtual-edge"`. It also takes `Ipv4CidrBlock`, `VlanMode`, `DefaultNativeVlan`, `AvailabilityZone` and `AvailabilityZoneId`.

**`EC2SecondarySubnet`** requires `SecondaryNetworkId`. It also takes `Ipv4CidrBlock`, `AvailabilityZone` and `AvailabilityZoneId`. `Ipv6CidrBlock` is only for a virtual edge network, and has a size from `/44` to `/64`.

Every parameter except `Tags` is fixed.

### Virtual edge network gateway

A virtual edge network gateway routes the traffic of a secondary network with the type `"virtual-edge"`. Every parameter except `Tags` is fixed. Deploy waits until each resource is ready, and until it is deleted.

| Class | Parameters |
| :--- | :--- |
| `EC2VirtualEdgeNetworkGateway` | `SecondaryNetworkId` is required |
| `EC2VirtualEdgeNetworkGatewayRouteTable` | `VirtualEdgeNetworkGatewayId` is required. `AddressType` is `"ipv4"` or `"ipv6"` |
| `EC2VirtualEdgeNetworkGatewayRouteTableAssociation` | `VirtualEdgeNetworkGatewayRouteTableId` and `SecondarySubnetId` are required. `BgpOptions` has `RoutePropagationEnabled`, and `RouteFilter` with a `MaxPrefixLength` |

Notation has no class for the addresses that the gateway may advertise.

### Local gateway

A local gateway connects an AWS Outpost to your network on premises. AWS creates the gateway itself. Every parameter except `Tags` is fixed.

| Class | Parameters |
| :--- | :--- |
| `EC2LocalGatewayRouteTable` | `LocalGatewayId` is required. `Mode` is `"direct-vpc-routing"` or `"coip"` |
| `EC2LocalGatewayRouteTableVpcAssociation` | `LocalGatewayRouteTableId` and `VpcId` are required |
| `EC2LocalGatewayVirtualInterfaceGroup` | `LocalGatewayId` is required. `LocalBgpAsn` or `LocalBgpAsnExtended` is the local BGP number |
| `EC2LocalGatewayVirtualInterface` | `LocalGatewayVirtualInterfaceGroupId`, `OutpostLagId`, `Vlan`, `LocalAddress` and `PeerAddress` are required. `PeerBgpAsn` or `PeerBgpAsnExtended` is the BGP number of the other side |
| `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation` | `LocalGatewayRouteTableId` and `LocalGatewayVirtualInterfaceGroupId` are required |

Notation has no class for the routes in a local gateway route table. Deploy waits until an interface or an interface group is deleted, but not until a route table or an association is.

### Permissions of untested resources

Deploy needs these permissions of `ec2`, and `CreateTags` and `DeleteTags` for tags:

| Class | Permissions |
| :--- | :--- |
| `EC2TrafficMirrorTarget` | `CreateTrafficMirrorTarget`, `DescribeTrafficMirrorTargets`, `DeleteTrafficMirrorTarget` |
| `EC2TrafficMirrorFilterRule` | `CreateTrafficMirrorFilterRule`, `DescribeTrafficMirrorFilterRules`, `ModifyTrafficMirrorFilterRule`, `DeleteTrafficMirrorFilterRule` |
| `EC2TrafficMirrorSession` | `CreateTrafficMirrorSession`, `DescribeTrafficMirrorSessions`, `ModifyTrafficMirrorSession`, `DeleteTrafficMirrorSession` |
| `EC2NetworkInterfacePermission` | `CreateNetworkInterfacePermission`, `DescribeNetworkInterfacePermissions`, `DeleteNetworkInterfacePermission` |
| `EC2CapacityReservationFleet` | `CreateCapacityReservationFleet`, `DescribeCapacityReservationFleets`, `ModifyCapacityReservationFleet`, `CancelCapacityReservationFleets` |
| `EC2MetricCategory` | `CreateMetricCategory`, `DescribeMetricCategories`, `ModifyMetricCategory`, `DeleteMetricCategory` |
| `EC2SecondaryNetwork` | `CreateSecondaryNetwork`, `DescribeSecondaryNetworks`, `DeleteSecondaryNetwork` |
| `EC2SecondarySubnet` | `CreateSecondarySubnet`, `DescribeSecondarySubnets`, `DeleteSecondarySubnet` |
| `EC2VirtualEdgeNetworkGateway` | `CreateVirtualEdgeNetworkGateway`, `DescribeVirtualEdgeNetworkGateways`, `DeleteVirtualEdgeNetworkGateway` |
| `EC2VirtualEdgeNetworkGatewayRouteTable` | `CreateVirtualEdgeNetworkGatewayRouteTable`, `DescribeVirtualEdgeNetworkGatewayRouteTables`, `DeleteVirtualEdgeNetworkGatewayRouteTable` |
| `EC2VirtualEdgeNetworkGatewayRouteTableAssociation` | `CreateVirtualEdgeNetworkGatewayRouteTableAssociation`, `DescribeVirtualEdgeNetworkGatewayRouteTableAssociations`, `DeleteVirtualEdgeNetworkGatewayRouteTableAssociation` |
| `EC2LocalGatewayRouteTable` | `CreateLocalGatewayRouteTable`, `DescribeLocalGatewayRouteTables`, `DeleteLocalGatewayRouteTable` |
| `EC2LocalGatewayRouteTableVpcAssociation` | `CreateLocalGatewayRouteTableVpcAssociation`, `DescribeLocalGatewayRouteTableVpcAssociations`, `DeleteLocalGatewayRouteTableVpcAssociation` |
| `EC2LocalGatewayVirtualInterfaceGroup` | `CreateLocalGatewayVirtualInterfaceGroup`, `DescribeLocalGatewayVirtualInterfaceGroups`, `DeleteLocalGatewayVirtualInterfaceGroup` |
| `EC2LocalGatewayVirtualInterface` | `CreateLocalGatewayVirtualInterface`, `DescribeLocalGatewayVirtualInterfaces`, `DeleteLocalGatewayVirtualInterface` |
| `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation` | `CreateLocalGatewayRouteTableVirtualInterfaceGroupAssociation`, `DescribeLocalGatewayRouteTableVirtualInterfaceGroupAssociations`, `DeleteLocalGatewayRouteTableVirtualInterfaceGroupAssociation` |

AWS's list of permissions doesn't have those of `EC2MetricCategory` and the three virtual edge classes yet. They probably have the names of the calls, as shown here.
