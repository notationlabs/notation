# Amazon EC2 networking

A VPC is a private network in an AWS region. Notation manages a VPC and the parts that connect and protect it. It doesn't manage EC2 instances.

| Class | Manages |
| :--- | :--- |
| [`EC2Vpc`](#vpc) | A private network with a range of IP addresses |
| [`EC2Subnet`](#subnet) | A part of the VPC's range, in one Availability Zone |
| [`EC2InternetGateway`](#internet-gateway) | The connection between a VPC and the internet |
| [`EC2EgressOnlyInternetGateway`](#egress-only-internet-gateway) | A gateway that only lets IPv6 traffic out of a VPC |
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

### Egress-only internet gateway

With this gateway, instances can connect to the internet over IPv6, but the internet can't connect to them. The VPC needs an IPv6 range, and a route has to send the traffic to the gateway:

```ts [infra/ipv6.ts]
import {
  EC2EgressOnlyInternetGateway,
  EC2Route,
  EC2RouteTable,
  EC2Vpc,
} from "@notation/aws/resources/ec2";

const vpc = new EC2Vpc("private-vpc", {
  config: { CidrBlock: "10.1.0.0/16", AmazonProvidedIpv6CidrBlock: true },
});
const VpcId = vpc.outputRef("VpcId");

const egress = new EC2EgressOnlyInternetGateway("private-egress", {
  config: { VpcId, Tags: { Name: "private" } },
});

const routes = new EC2RouteTable("private-routes", { config: { VpcId } });

export const outbound = new EC2Route("private-outbound", {
  config: {
    RouteTableId: routes.outputRef("RouteTableId"),
    Destination: "::/0",
    EgressOnlyInternetGatewayId: egress.outputRef(
      "EgressOnlyInternetGatewayId",
    ),
  },
});
```

The output is `EgressOnlyInternetGatewayId`. `VpcId` is required and fixed. A VPC can have one egress-only internet gateway, and a region 5 by default.

**Delete this gateway before you change a fixed parameter of its VPC, such as `CidrBlock`.** Deploy doesn't delete the gateway before the VPC. It would delete the other parts of the network, and then stop because EC2 refuses to delete the VPC. So remove the gateway and its routes from your code and deploy, then change the VPC and deploy, then add them again.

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
| `EC2EgressOnlyInternetGateway` | `CreateEgressOnlyInternetGateway`, `DescribeEgressOnlyInternetGateways`, `DeleteEgressOnlyInternetGateway` |
| `EC2RouteTable` | `CreateRouteTable`, `DescribeRouteTables`, `DeleteRouteTable` |
| `EC2Route` | `CreateRoute`, `DescribeRouteTables`, `ReplaceRoute`, `DeleteRoute` |
| `EC2RouteTableAssociation` | `AssociateRouteTable`, `DescribeRouteTables`, `ReplaceRouteTableAssociation`, `DisassociateRouteTable` |
| `EC2SecurityGroup` | `CreateSecurityGroup`, `DescribeSecurityGroups`, `DeleteSecurityGroup` |
| `EC2SecurityGroupRule` | `AuthorizeSecurityGroupIngress`, `AuthorizeSecurityGroupEgress`, `DescribeSecurityGroupRules`, `ModifySecurityGroupRules`, `RevokeSecurityGroupIngress`, `RevokeSecurityGroupEgress` |
