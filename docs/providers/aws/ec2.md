# Amazon EC2

Amazon EC2 runs virtual servers, which it calls instances, in a VPC, a private network in an AWS region. Notation manages the network, the instances, and what an instance uses, such as a volume.

These classes manage a VPC and the parts that connect and protect it:

| Class                                                  | Manages                                             |
| :----------------------------------------------------- | :-------------------------------------------------- |
| [`EC2Vpc`](#vpc)                                       | A private network with a range of IP addresses      |
| [`EC2Subnet`](#subnet)                                 | A part of the VPC's range, in one Availability Zone |
| [`EC2InternetGateway`](#internet-gateway)              | The connection between a VPC and the internet       |
| [`EC2RouteTable`](#route-table)                        | A set of routes that subnets can share              |
| [`EC2Route`](#route)                                   | Where traffic for a range of addresses goes         |
| [`EC2RouteTableAssociation`](#route-table-association) | Which route table a subnet uses                     |
| [`EC2SecurityGroup`](#security-group)                  | A firewall for the resources that use it            |
| [`EC2SecurityGroupRule`](#security-group-rule)         | Traffic that a security group allows                |
| [`EC2VpcEndpoint`](#vpc-endpoint)                      | A private way from a VPC to a service, such as S3   |

These classes manage instances. To keep several instances running, use an [Auto Scaling group](./auto-scaling.md#auto-scaling-group).

| Class                                                | Manages                                                | Status       |
| :--------------------------------------------------- | :----------------------------------------------------- | :----------- |
| [`EC2LaunchTemplate`](#launch-template)              | The settings for new instances, in versions            | Tested       |
| [`EC2Instance`](#instance)                           | One virtual server                                     | Tested       |
| [`EC2Volume`](#volume)                               | A disk that outlives the instance that uses it         | **Untested** |
| [`EC2ElasticIp`](#elastic-ip)                        | A public IPv4 address that stays the same              | **Untested** |
| [`EC2ElasticIpAssociation`](#elastic-ip-association) | Which instance or network interface uses an Elastic IP | **Untested** |

These classes manage less common parts of EC2. All of them but the NAT gateway are [Untested](#untested-resources):

| Class                                                                                | Manages                                                                      | Status       |
| :----------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- | :----------- |
| [`EC2TrafficMirrorTarget`](#traffic-mirroring)                                       | Where copies of network packets go                                           | **Untested** |
| [`EC2TrafficMirrorFilterRule`](#traffic-mirroring)                                   | Which packets a traffic mirror filter copies                                 | **Untested** |
| [`EC2TrafficMirrorSession`](#traffic-mirroring)                                      | The copying of packets from a network interface to a target                  | **Untested** |
| [`EC2NetworkInterfacePermission`](#network-interface-permission)                     | The right of another account or service to use a network interface           | **Untested** |
| [`EC2CapacityReservationFleet`](#capacity-reservation-fleet)                         | Reserved capacity across several instance types                              | **Untested** |
| [`EC2MetricCategory`](#metric-category)                                              | A named set of metrics                                                       | **Untested** |
| [`EC2SecondaryNetwork`](#secondary-network)                                          | A network for RDMA or for a virtual edge                                     | **Untested** |
| [`EC2SecondarySubnet`](#secondary-network)                                           | A part of a secondary network                                                | **Untested** |
| [`EC2VirtualEdgeNetworkGateway`](#virtual-edge-network-gateway)                      | The gateway of a secondary network                                           | **Untested** |
| [`EC2VirtualEdgeNetworkGatewayRouteTable`](#virtual-edge-network-gateway)            | A route table of that gateway                                                | **Untested** |
| [`EC2VirtualEdgeNetworkGatewayRouteTableAssociation`](#virtual-edge-network-gateway) | Which of those route tables a secondary subnet uses                          | **Untested** |
| [`EC2LocalGatewayRouteTable`](#local-gateway)                                        | A route table of an Outpost's local gateway                                  | **Untested** |
| [`EC2LocalGatewayRouteTableVpcAssociation`](#local-gateway)                          | Which VPC uses a local gateway route table                                   | **Untested** |
| [`EC2LocalGatewayVirtualInterfaceGroup`](#local-gateway)                             | A group of virtual interfaces                                                | **Untested** |
| [`EC2LocalGatewayVirtualInterface`](#local-gateway)                                  | A connection from an Outpost to a network on premises                        | **Untested** |
| [`EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation`](#local-gateway)        | Which interface group a local gateway route table uses                       | **Untested** |
| [`EC2DhcpOptions`](#dhcp-options-and-network-acl)                                    | The DNS servers and domain name that instances get                           | **Untested** |
| [`EC2DhcpOptionsAssociation`](#dhcp-options-and-network-acl)                         | Which DHCP options a VPC uses                                                | **Untested** |
| [`EC2NetworkAcl`](#dhcp-options-and-network-acl)                                     | A firewall for whole subnets                                                 | **Untested** |
| [`EC2NetworkAclEntry`](#network-acl-entry)                                           | A numbered rule of a network ACL                                             | **Untested** |
| [`EC2VpcCidrBlockAssociation`](#vpc-cidr-block-association)                          | One more range of addresses for a VPC                                        | **Untested** |
| [`EC2NetworkInterface`](#network-interface)                                          | A network interface that keeps its addresses when it moves between instances | **Untested** |
| [`EC2VolumeAttachment`](#volume-attachment)                                          | Which instance uses a volume                                                 | **Untested** |
| [`EC2ManagedPrefixList`](#managed-prefix-list)                                       | A set of address ranges for security groups and route tables                 | **Untested** |
| [`EC2VpcEndpointService`](#vpc-endpoint-service)                                     | A service of yours that others reach through a VPC endpoint                  | **Untested** |
| [`EC2InstanceConnectEndpoint`](#instance-connect-endpoint)                           | Access to instances without a public address                                 | **Untested** |
| [`EC2VpcBlockPublicAccessExclusion`](#public-access-exclusion)                       | A subnet that can use the internet although the region blocks it             | **Untested** |
| [`EC2FlowLog`](#flow-log)                                                            | A record of the traffic of a VPC, subnet or network interface                | **Untested** |
| [`EC2VpcEndpointConnectionNotification`](#endpoint-connection-notification)          | Messages to an SNS topic about the connections of an endpoint                | **Untested** |
| [`EC2VpcPeeringConnection`](#vpc-peering-connection)                                 | A private connection between two VPCs                                        | **Untested** |
| [`EC2CarrierGateway`](#gateways)                                                     | The gateway of a VPC in a Wavelength Zone                                    | **Untested** |
| [`EC2EgressOnlyInternetGateway`](#gateways)                                          | IPv6 connections from a VPC to the internet, but not back                    | **Untested** |
| [`EC2VpnGateway`](#gateways)                                                         | The AWS side of a VPN connection                                             | **Untested** |
| [`EC2VpnConcentrator`](#gateways)                                                    | A transit gateway attachment for the VPNs of many sites                      | **Untested** |
| [`EC2CustomerGateway`](#vpn-connection)                                              | Your side of a VPN connection                                                | **Untested** |
| [`EC2VpnConnection`](#vpn-connection)                                                | A Site-to-Site VPN connection with two tunnels                               | **Untested** |
| [`EC2RouteServer`](#route-server)                                                    | A server that learns routes over BGP                                         | **Untested** |
| [`EC2RouteServerEndpoint`](#route-server)                                            | The address of a route server in a subnet                                    | **Untested** |
| [`EC2RouteServerPeer`](#route-server)                                                | A BGP session between an endpoint and an appliance                           | **Untested** |
| [`EC2SecondaryNetworkAcl`](#secondary-network)                                       | A firewall for secondary subnets                                             | **Untested** |
| [`EC2SecondaryNetworkAclAssociation`](#secondary-network)                            | Which network ACL a secondary subnet uses                                    | **Untested** |
| [`EC2VirtualEdgeNetworkRouteServerPeer`](#secondary-network)                         | A BGP session in a secondary subnet                                          | **Untested** |
| [`EC2TransitGatewayRouteTable`](#transit-gateway-routing)                            | A route table of a transit gateway                                           | **Untested** |
| [`EC2TransitGatewayRoute`](#transit-gateway-routing)                                 | A static route in that table                                                 | **Untested** |
| [`EC2TransitGatewayRouteTableAssociation`](#transit-gateway-routing)                 | Which route table the traffic from an attachment uses                        | **Untested** |
| [`EC2TransitGatewayPrefixListReference`](#transit-gateway-routing)                   | A route for all ranges in a prefix list                                      | **Untested** |
| [`EC2TransitGatewayRouteTableAnnouncement`](#transit-gateway-routing)                | The announcement of a route table to a peer                                  | **Untested** |
| [`EC2TransitGatewayPolicyTable`](#transit-gateway-routing)                           | A set of rules that choose a route table                                     | **Untested** |
| [`EC2TransitGatewayPolicyTableEntry`](#transit-gateway-routing)                      | A rule in a policy table                                                     | **Untested** |
| [`EC2TransitGatewayPeeringAttachment`](#transit-gateway-attachments)                 | A connection to another transit gateway                                      | **Untested** |
| [`EC2TransitGatewayConnect`](#transit-gateway-attachments)                           | An attachment for appliances that use GRE                                    | **Untested** |
| [`EC2TransitGatewayConnectPeer`](#transit-gateway-attachments)                       | A GRE tunnel to an appliance                                                 | **Untested** |
| [`EC2TransitGatewayMulticastDomain`](#transit-gateway-attachments)                   | A multicast network on a transit gateway                                     | **Untested** |
| [`EC2TransitGatewayMeteringPolicy`](#transit-gateway-attachments)                    | How the use of a transit gateway is metered                                  | **Untested** |
| [`EC2TransitGateway`](#transit-gateway)                                              | A hub that connects VPCs and VPNs                                            | **Untested** |
| [`EC2TransitGatewayVpcAttachment`](#transit-gateway-vpc-attachment)                  | The connection between a VPC and a transit gateway                           | **Untested** |
| [`EC2ClientVpnEndpoint`](#client-vpn)                                                | The endpoint that people connect to with a VPN client                        | **Untested** |
| [`EC2ClientVpnTargetNetwork`](#client-vpn)                                           | The subnet that a Client VPN endpoint reaches                                | **Untested** |
| [`EC2ClientVpnRoute`](#client-vpn)                                                   | Where a Client VPN endpoint sends the traffic for a range of addresses       | **Untested** |
| [`EC2ClientVpnAuthorizationRule`](#client-vpn)                                       | Who can reach a network through a Client VPN endpoint                        | **Untested** |
| [`EC2PlacementGroup`](#placement-group)                                              | Where instances run relative to each other                                   | **Untested** |
| [`EC2InstanceEventWindow`](#instance-event-window)                                   | The hours for scheduled maintenance of instances                             | **Untested** |
| [`EC2CapacityManagerDataExport`](#capacity-manager-data-export)                      | An export of capacity data to S3                                             | **Untested** |
| [`EC2Ipam`](#ipam)                                                                   | An IP Address Manager, which plans and tracks IP addresses                   | **Untested** |
| [`EC2IpamPool`](#ipam)                                                               | A pool of addresses in an IPAM scope                                         | **Untested** |
| [`EC2IpamScope`](#ipam)                                                              | A private address space in IPAM                                              | **Untested** |
| [`EC2IpamPrefixListResolver`](#ipam)                                                 | Rules that select address ranges for prefix lists                            | **Untested** |
| [`EC2IpamExternalResourceVerificationToken`](#ipam)                                  | A token that proves that you control an address range                        | **Untested** |
| [`EC2VerifiedAccessTrustProvider`](#verified-access-trust-provider)                  | The identities that Verified Access trusts                                   | **Untested** |
| [`EC2VerifiedAccessInstance`](#verified-access-instance-and-group)                   | The trust providers and groups of Verified Access, and its logs              | **Untested** |
| [`EC2VerifiedAccessGroup`](#verified-access-instance-and-group)                      | Applications that share an access policy                                     | **Untested** |
| [`EC2KeyPair`](#key-pair)                                                            | A public key for access to new instances                                     | **Untested** |
| [`EC2Snapshot`](#snapshot)                                                           | A backup of an EBS volume                                                    | **Untested** |
| [`EC2Image`](#machine-image)                                                         | A machine image (AMI), made from an instance                                 | **Untested** |
| [`EC2ImageUsageReport`](#image-usage-report)                                         | A report of how a machine image is used                                      | **Untested** |
| [`EC2PublicIpv4Pool`](#public-ipv4-pool)                                             | A pool for your own public IPv4 addresses                                    | **Untested** |
| [`EC2NetworkInsightsPath`](#network-analysis)                                        | A path for Reachability Analyzer to test                                     | **Untested** |
| [`EC2NetworkInsightsAccessScope`](#network-analysis)                                 | The traffic for Network Access Analyzer to look for                          | **Untested** |
| [`EC2NatGateway`](#nat-gateway)                                                      | Access to other networks for instances without a public address              | Tested       |
| [`EC2SecurityGroupVpcAssociation`](#security-group-in-another-vpc)                   | The use of a security group in another VPC                                   | **Untested** |
| [`EC2RouteServerAssociation`](#route-server)                                         | Which VPC a route server works in                                            | **Untested** |
| [`EC2RouteServerPropagation`](#route-server)                                         | Which route table gets the routes of a route server                          | **Untested** |
| [`EC2TransitGatewayRouteTablePropagation`](#transit-gateway-routing)                 | Which attachment adds its routes to a route table                            | **Untested** |
| [`EC2TransitGatewayMulticastGroupMember`](#transit-gateway-attachments)              | A network interface that receives multicast traffic                          | **Untested** |
| [`EC2IpamPrefixListResolverTarget`](#ipam-prefix-list-target)                        | A prefix list that IPAM keeps up to date                                     | **Untested** |
| [`EC2SnapshotLock`](#snapshot-lock)                                                  | Protection of a snapshot against deletion                                    | **Untested** |
| [`EC2WindowsFastLaunch`](#windows-fast-launch)                                       | Snapshots that make a Windows image start faster                             | **Untested** |
| [`EC2AwsNetworkPerformanceMetricSubscription`](#network-performance-metrics)         | CloudWatch metrics for the latency between Regions or zones                  | **Untested** |
| [`EC2NetworkInsightsAnalysis`](#network-analysis)                                    | A run of Reachability Analyzer                                               | **Untested** |
| [`EC2NetworkInsightsAccessScopeAnalysis`](#network-analysis)                         | A run of Network Access Analyzer                                             | **Untested** |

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

EC2 refuses to delete a VPC, subnet or security group that is still in use, such as by an instance. Deploy waits for up to 7 minutes until a subnet, a security group or an internet gateway is free, because AWS can keep the addresses of a deleted load balancer for a while. If it is still in use after that, the deploy stops, so remove what uses it first.

**Deploy never takes over an existing resource.** It fails if the route, the rule or the subnet's route table already exists. If a deploy is interrupted while it creates a VPC, subnet, gateway, route table or rule, the next deploy can't find it and may create another. It prints a warning, so look for the first one in EC2.

## Reference

Every class in this section except `EC2Route` and `EC2RouteTableAssociation` also takes `Tags`. A tag with the key `Name` is the name that the AWS console shows.

### VPC

The output is `VpcId`.

| Parameter                                                                    | Description                                                                    |
| :--------------------------------------------------------------------------- | :----------------------------------------------------------------------------- |
| `CidrBlock`                                                                  | Fixed. An IPv4 range from `/16` to `/28`                                       |
| `InstanceTenancy`                                                            | Fixed. `"default"` or `"dedicated"`, which costs more                          |
| `EnableDnsSupport`                                                           | Whether Amazon's DNS server answers in the VPC. Default `true`                 |
| `EnableDnsHostnames`                                                         | Whether instances get DNS hostnames. Needs `EnableDnsSupport`. Default `false` |
| `EnableNetworkAddressUsageMetrics`                                           | Whether CloudWatch gets metrics of the addresses in use. Default `false`       |
| `AmazonProvidedIpv6CidrBlock`                                                | Fixed. `true` asks Amazon for an IPv6 range. The range isn't an output         |
| `Ipv6CidrBlock`, `Ipv6Pool`, `Ipv6CidrBlockNetworkBorderGroup`               | Fixed. An IPv6 range of your own                                               |
| `Ipv4IpamPoolId`, `Ipv4NetmaskLength`, `Ipv6IpamPoolId`, `Ipv6NetmaskLength` | Fixed. Ranges from an IPAM pool                                                |

**Deploy asks you to approve a replacement, because other resources run in the VPC.** It refuses to replace the VPC only because an IPv6 input changed. To replace it anyway, pass `--replace` with its ID. If you change an IPv6 input of a subnet and replace its VPC in the same deploy, pass `--replace` for the subnet too.

EC2 creates a default security group, network ACL and route table with the VPC, and deletes them with it. Notation doesn't manage them, and neither DHCP options nor encryption controls.

### Subnet

The output is `SubnetId`.

| Parameter                                                                         | Description                                                                          |
| :-------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| `VpcId`                                                                           | Required and fixed                                                                   |
| `CidrBlock`                                                                       | Fixed. An IPv4 range within that of the VPC                                          |
| `AvailabilityZone`, `AvailabilityZoneId`                                          | Fixed. Set at most one. EC2 chooses a zone if you leave out both                     |
| `Ipv6CidrBlock`                                                                   | Fixed. An IPv6 range within that of the VPC                                          |
| `Ipv4IpamPoolId`, `Ipv4NetmaskLength`, `Ipv6IpamPoolId`, `Ipv6NetmaskLength`      | Fixed. Ranges from an IPAM pool                                                      |
| `MapPublicIpOnLaunch`                                                             | Whether instances get a public IPv4 address. Default `false`                         |
| `AssignIpv6AddressOnCreation`                                                     | Whether network interfaces get an IPv6 address. Default `false`                      |
| `EnableDns64`                                                                     | Whether DNS returns IPv6 addresses for services that only have IPv4. Default `false` |
| `PrivateDnsHostnameTypeOnLaunch`                                                  | `"ip-name"` or `"resource-name"`. Default `"ip-name"`                                |
| `EnableResourceNameDnsARecordOnLaunch`, `EnableResourceNameDnsAAAARecordOnLaunch` | Whether DNS answers for the resource names of instances. Default `false`             |

Deploy asks you to approve a replacement, and refuses to replace the subnet only because an IPv6 input changed, as for a [VPC](#vpc).

Notation can't manage subnets with only IPv6, or those on an Outpost.

### Internet gateway

The output is `InternetGatewayId`. `VpcId` is the VPC that the gateway is attached to. Deploy attaches, moves and detaches the gateway in place. A VPC can have one internet gateway.

### Route table

The output is `RouteTableId`. `VpcId` is required and fixed.

### Route

| Parameter                                                                                                                                                                                                | Description                                                                                        |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| `RouteTableId`                                                                                                                                                                                           | Required and fixed                                                                                 |
| `Destination`                                                                                                                                                                                            | Required and fixed. An IPv4 range, an IPv6 range or the ID of a prefix list, such as `pl-1a2b3c4d` |
| `GatewayId`                                                                                                                                                                                              | An internet gateway or a virtual private gateway                                                   |
| `NatGatewayId`, `InstanceId`, `NetworkInterfaceId`, `TransitGatewayId`, `VpcPeeringConnectionId`, `EgressOnlyInternetGatewayId`, `CarrierGatewayId`, `LocalGatewayId`, `CoreNetworkArn`, `OdbNetworkArn` | Other targets                                                                                      |

A route needs exactly one target, and deploy changes it in place. A VPC endpoint can't be a target.

Write a range as EC2 stores it, without bits after the prefix. Plan refuses `10.0.0.7/16` and names `10.0.0.0/16`.

### Route table association

| Parameter      | Description                          |
| :------------- | :----------------------------------- |
| `SubnetId`     | Required and fixed                   |
| `RouteTableId` | Required. Deploy changes it in place |

A subnet without an association uses the main route table of its VPC, also after you delete the association. The output `AssociationId` changes with the route table. Notation can't associate a gateway with a route table.

### Security group

The output is `GroupId`. Deploy generates the group's name.

| Parameter     | Description                                   |
| :------------ | :-------------------------------------------- |
| `Description` | Required and fixed. Up to 255 characters      |
| `VpcId`       | Fixed. Default: the default VPC of the region |

**EC2 gives each new group a rule that allows all outbound traffic.** Notation doesn't manage or remove this rule. To limit outbound traffic, delete the rule in EC2 after the first deploy.

A change of `Description` creates a new group before it deletes the old one. Its rules are deleted from the old group and created in the new one, so traffic can be blocked for a moment.

### Security group rule

| Parameter                                                   | Description                                                                                         |
| :---------------------------------------------------------- | :-------------------------------------------------------------------------------------------------- |
| `GroupId`                                                   | Required and fixed                                                                                  |
| `IsEgress`                                                  | Fixed. `true` for outbound traffic. Default `false`                                                 |
| `IpProtocol`                                                | Required. `"tcp"`, `"udp"`, `"icmp"`, `"icmpv6"`, the number of another protocol, or `"-1"` for all |
| `FromPort`, `ToPort`                                        | The ports, or the ICMP type and code. Required for the four named protocols, and refused for others |
| `CidrIpv4`, `CidrIpv6`, `PrefixListId`, `ReferencedGroupId` | Who can connect, or where traffic can go. Set exactly one                                           |
| `Description`                                               | Up to 255 characters                                                                                |

Deploy changes a rule in place, but refuses a change from one kind of source to another, such as from `CidrIpv4` to `ReferencedGroupId`. Declare the new rule with another ID instead.

### VPC endpoint

An endpoint takes the traffic for a service through AWS's network instead of the internet. This one connects the private subnets of the shop to S3, and only allows its own bucket:

```ts [infra/network.ts]
import { EC2VpcEndpoint } from "@notation/aws/resources/ec2";

export const s3 = new EC2VpcEndpoint("shop-s3", {
  config: {
    VpcId,
    ServiceName: "com.amazonaws.eu-west-2.s3",
    RouteTableIds: [routes.outputRef("RouteTableId")],
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: "*",
          Action: ["s3:GetObject", "s3:PutObject"],
          Resource: "arn:aws:s3:::shop-uploads/*",
        },
      ],
    },
  },
});
```

**A `"Gateway"` endpoint is free, and the other types cost money for each hour.** Notation is tested with a gateway endpoint without route tables and with an interface endpoint. The other types are untested.

The outputs are `VpcEndpointId`, `State`, `DnsEntries` and `NetworkInterfaceIds`.

| Parameter                                       | Description                                                                                                                                                           |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VpcId`                                         | Required and fixed                                                                                                                                                    |
| `VpcEndpointType`                               | Fixed. `"Gateway"` for S3 and DynamoDB, `"Interface"` for most services, `"GatewayLoadBalancer"`, `"Resource"`, `"ServiceNetwork"` or `"Tunnel"`. Default `"Gateway"` |
| `ServiceName`, `ServiceRegion`                  | Fixed. The service, such as `com.amazonaws.eu-west-2.s3`, and its region if it is another one                                                                         |
| `ResourceConfigurationArn`, `ServiceNetworkArn` | Fixed. What a `"Resource"` or `"ServiceNetwork"` endpoint connects to                                                                                                 |
| `RouteTableIds`                                 | The route tables that send traffic to a gateway endpoint. Deploy removes others                                                                                       |
| `SubnetIds`                                     | The subnets in which the endpoint gets a network interface. Deploy removes others                                                                                     |
| `SecurityGroupIds`                              | The security groups of the network interfaces. By default the default group of the VPC                                                                                |
| `PolicyDocument`                                | Who can do what through the endpoint. By default everything is allowed                                                                                                |
| `PrivateDnsEnabled`, `DnsOptions`               | Whether and how the DNS name of the service leads to the endpoint                                                                                                     |
| `IpAddressType`                                 | `"ipv4"`, `"ipv6"` or `"dualstack"`                                                                                                                                   |

Deploy adds and removes route tables, subnets and security groups in place. Traffic to the service can stop for a moment when a route table changes. If you remove `PolicyDocument`, deploy restores AWS's policy, which allows everything.

You can't remove `SecurityGroupIds`, `IpAddressType`, `DnsOptions` or `PrivateDnsEnabled` once you have set them, because AWS doesn't document how to reset them. Set the value that you want instead. Deploy only notices changes of these four outside Notation if your code sets them.

**Plan and deploy refuse to replace an endpoint**, because that would cut off its traffic. Declare another one with a new ID, and then remove the old one.

If the owner of the service has to accept the endpoint, deploy doesn't wait for this, and `State` is `"pendingacceptance"`. If EC2 reports the endpoint as failed, rejected or expired, deploy stops. Correct the cause, delete the endpoint in AWS, and deploy again.

EC2 can have several endpoints for one service, so an interrupted deploy can leave one behind, and the next deploy makes another.

Notation doesn't manage fixed IP addresses for the network interfaces, or who pays for an endpoint that is shared.

### Permissions

Deploy needs these permissions of `ec2`, and `CreateTags` and `DeleteTags` for tags:

| Class                      | Permissions                                                                                                                                                                          |
| :------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EC2Vpc`                   | `CreateVpc`, `DescribeVpcs`, `DescribeVpcAttribute`, `ModifyVpcAttribute`, `DeleteVpc`                                                                                               |
| `EC2Subnet`                | `CreateSubnet`, `DescribeSubnets`, `ModifySubnetAttribute`, `DeleteSubnet`                                                                                                           |
| `EC2InternetGateway`       | `CreateInternetGateway`, `DescribeInternetGateways`, `AttachInternetGateway`, `DetachInternetGateway`, `DeleteInternetGateway`                                                       |
| `EC2RouteTable`            | `CreateRouteTable`, `DescribeRouteTables`, `DeleteRouteTable`                                                                                                                        |
| `EC2Route`                 | `CreateRoute`, `DescribeRouteTables`, `ReplaceRoute`, `DeleteRoute`                                                                                                                  |
| `EC2RouteTableAssociation` | `AssociateRouteTable`, `DescribeRouteTables`, `ReplaceRouteTableAssociation`, `DisassociateRouteTable`                                                                               |
| `EC2SecurityGroup`         | `CreateSecurityGroup`, `DescribeSecurityGroups`, `DeleteSecurityGroup`                                                                                                               |
| `EC2SecurityGroupRule`     | `AuthorizeSecurityGroupIngress`, `AuthorizeSecurityGroupEgress`, `DescribeSecurityGroupRules`, `ModifySecurityGroupRules`, `RevokeSecurityGroupIngress`, `RevokeSecurityGroupEgress` |
| `EC2VpcEndpoint`           | `CreateVpcEndpoint`, `DescribeVpcEndpoints`, `ModifyVpcEndpoint`, `DeleteVpcEndpoints`                                                                                               |

## Instances

An instance starts from a machine image (AMI) and has a type, such as `t3.micro`, that sets its CPU and memory. You can declare one instance, or write its settings in a launch template that an Auto Scaling group uses.

### Launch template

This template starts a web server on each new instance:

```ts [infra/web.ts]
import { EC2LaunchTemplate } from "@notation/aws/resources/ec2";
import { web } from "./network";

export const template = new EC2LaunchTemplate("shop-web-template", {
  config: {
    LaunchTemplateName: "shop-web",
    LaunchTemplateData: {
      ImageId:
        "resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64", // <- the latest Amazon Linux
      InstanceType: "t3.micro",
      SecurityGroupIds: [web.outputRef("GroupId")],
      MetadataOptions: { HttpTokens: "required" },
    },
    UserData: "#!/bin/sh\ndnf install -y nginx\nsystemctl enable --now nginx\n",
  },
});
```

A launch template has numbered versions, and one of them is the default version. **When you change `LaunchTemplateData`, `UserData` or `VersionDescription`, deploy makes a new version and then makes it the default one.** Instances that already run don't change. The older versions stay, together with their user data, until the template is deleted.

The outputs are `LaunchTemplateId` and `DefaultVersion`, the number of the version with your config.

| Parameter            | Description                                                                                         |
| :------------------- | :-------------------------------------------------------------------------------------------------- |
| `LaunchTemplateName` | Required. 3 to 128 characters. Deploy refuses to change it                                          |
| `LaunchTemplateData` | Required. The settings of the instances, with the names of the EC2 API                              |
| `UserData`           | See [User data](#user-data)                                                                         |
| `VersionDescription` | Up to 255 characters                                                                                |
| `Tags`               | The tags of the template. For the tags of the instances, use `LaunchTemplateData.TagSpecifications` |

Deploy never takes over a template that has the name. EC2 accepts some settings that can't start an instance, and only warns about them. Deploy then deletes what it just made and fails, so the default version stays as it was.

If someone makes another version the default one, or changes its settings, the next deploy makes your config the default again. Deploy can't see a member that EC2 adds to one of the settings in your config, such as another `MetadataOptions` member.

`LaunchTemplateData` refuses these members: security group names, kernel and RAM disk IDs, Elastic GPUs, Elastic Inference, a Spot request with an end date, and `UserData`, which is a parameter of its own.

### User data

`UserData` is a script or a [cloud-init](https://cloud-init.io) config that an instance runs when it starts for the first time. Write it as plain text of up to 16 KB, and deploy encodes it.

The state has a [hash](../../core/state.md#secret-values) of the user data, and plans and logs hide it. If it has a secret, pass the whole text from a [credential source](../../core/secrets.md#external-sources), which also keeps the secret out of your code. **It is still readable on the instance**, and for everyone who can read the template or the instance's attributes in EC2. A better way is to give the instance an IAM role, and let the script read the secret from Secrets Manager.

Deploy repairs user data that someone changed outside your code, unless it comes from a credential source. Then deploy can't see the change.

### Instance

`EC2Instance` was tested on AWS with a launch template. Deploy never replaces it.

> **`EC2Volume` and `EC2ElasticIp` are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`.

```ts [infra/bastion.ts]
import { EC2Instance } from "@notation/aws/resources/ec2";
import { template } from "./web";

export const bastion = new EC2Instance("shop-bastion", {
  config: {
    LaunchTemplate: {
      LaunchTemplateId: template.outputRef("LaunchTemplateId"),
      Version: "1", // <- a number, so that a new version doesn't replace the instance
    },
    SubnetId: "subnet-0a1b2c3d4e5f67890",
    DisableApiTermination: true,
    Tags: { Name: "shop-bastion" },
  },
});
```

**If you destroy the instance or remove it from your code, EC2 terminates it and deletes its root volume**, unless `DeleteOnTermination` of that volume is `false`. Data on instance store volumes is always lost. `DisableApiTermination: true` makes EC2 and deploy refuse the delete until you set it to `false` and deploy.

Deploy never stops, starts or reboots an instance. That decides what a change does:

| Change                                                                                                                                                                                                                                                                                                                                                                      | What deploy does                                                                                                  |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `SecurityGroupIds`, `SourceDestCheck`, `DisableApiTermination`, `DisableApiStop`, `InstanceInitiatedShutdownBehavior`, `MetadataOptions`, `Monitoring`, `CreditSpecification`, `MaintenanceOptions`, `Tags`                                                                                                                                                                 | Changes the running instance                                                                                      |
| `InstanceType`, `UserData`, `EbsOptimized`                                                                                                                                                                                                                                                                                                                                  | Fails until you stop the instance. Deploy again, and then start it. Changed user data doesn't run again by itself |
| `LaunchTemplate`, `ImageId`, `KeyName`, `SubnetId`, `PrivateIpAddress`, `Ipv6AddressCount`, `NetworkInterfaces`, `IamInstanceProfile`, `BlockDeviceMappings`, `Placement`, `CpuOptions`, `CapacityReservationSpecification`, `HibernationOptions`, `LicenseSpecifications`, `EnclaveOptions`, `PrivateDnsNameOptions`, `InstanceMarketOptions`, `NetworkPerformanceOptions` | Refuses the change, because only a new instance can have it. Declare an instance with another ID                  |

Deploy ignores a setting that you leave out, also when you remove it from your code. The exceptions are `SourceDestCheck`, whose default is `true`, and `Tags`. With a launch template, deploy leaves the tags that the template adds.

Deploy waits until the instance runs, but not until its user data has run. If someone terminates the instance, the next deploy makes a new one. A stopped instance stays as it is.

The outputs are `InstanceId`, `PrivateIpAddress`, `PublicIpAddress`, `PrivateDnsName`, `PublicDnsName`, `VpcId` and `AvailabilityZone`. The public address of an instance can change when it starts again.

Deploy refuses a persistent Spot request, because EC2 would start another instance after a delete. Don't use one in the launch template of an `EC2Instance` either. The tags of the volumes that EC2 makes with the instance, secondary interfaces and IPv6 addresses of your choice aren't parameters.

### Volume

An EBS volume is a disk. EC2 makes one with each instance, and this one is separate:

```ts [infra/data.ts]
import { EC2Volume } from "@notation/aws/resources/ec2";

export const data = new EC2Volume("shop-data", {
  config: {
    AvailabilityZone: "eu-west-2a",
    Size: 100,
    VolumeType: "gp3",
    Encrypted: true,
  },
});
```

**If you destroy the volume or remove it from your code, its data is deleted.** EC2 refuses that while the volume is attached. You can only restore it if a retention rule of the Recycle Bin covers it, so make a [snapshot](#snapshot) first.

| Parameter                                | Description                                                                           |
| :--------------------------------------- | :------------------------------------------------------------------------------------ |
| `AvailabilityZone`, `AvailabilityZoneId` | Fixed. Set exactly one                                                                |
| `Size`                                   | In GiB. Required without a snapshot                                                   |
| `VolumeType`, `Iops`, `Throughput`       | The kind of disk and its speed                                                        |
| `Encrypted`, `KmsKeyId`                  | Fixed                                                                                 |
| `SnapshotId`, `VolumeInitializationRate` | Fixed. The snapshot to copy, and how fast                                             |
| `OutpostArn`                             | Fixed                                                                                 |
| `MultiAttachEnabled`                     | Whether several instances can attach it. Default `false`                              |
| `TrimOnAttach`                           | `"enabled"` or `"disabled"`                                                           |
| `AutoEnableIO`                           | Whether I/O goes on when EC2 finds that the data may be inconsistent. Default `false` |

**A volume can only grow.** Deploy refuses a smaller `Size`, also if someone made the volume larger outside your code. After it has grown, extend the file system on the instance yourself. EC2 then optimizes the volume for up to some hours, and deploy refuses another change until that is done. EC2 allows 4 changes in 24 hours.

Deploy ignores `Size`, `VolumeType`, `Iops`, `Throughput` and `TrimOnAttach` when you leave them out, also when you remove them from your code. To attach the volume to an instance, use a [volume attachment](#volume-attachment). Notation doesn't copy another volume, or manage a volume in several zones. The output is `VolumeId`.

### Elastic IP

```ts [infra/address.ts]
import { EC2ElasticIp } from "@notation/aws/resources/ec2";

export const address = new EC2ElasticIp("shop-address", {
  config: { Tags: { Name: "shop" } },
});
```

AWS charges for the address while you have it. The outputs are `AllocationId`, `PublicIp`, and `CarrierIp` or `CustomerOwnedIp` for those kinds of address.

**If you destroy the address or remove it from your code, AWS can give it to someone else.** So deploy refuses the delete while the address is associated with an instance or a network interface. Disassociate it first.

Only `Tags` can change. `PublicIpv4Pool`, `NetworkBorderGroup`, `CustomerOwnedIpv4Pool` and `IpamPoolId` are fixed, and choose where the address comes from. To use the address, [associate it](#elastic-ip-association). Notation doesn't set its reverse DNS name or recover an address that you released.

If the reply to a create gets lost, the next deploy can't find the address. Look for it in EC2 before you deploy again. For a launch template, an instance and a volume, deploy repeats the same request, which can't make a second one.

### Elastic IP association

`EC2ElasticIpAssociation` gives an Elastic IP to an instance or to a network interface. It is [Untested](#untested-resources), like the address. This gives the address from above to the [bastion](#instance):

```ts [infra/address.ts]
import { EC2ElasticIpAssociation } from "@notation/aws/resources/ec2";

export const bastionAddress = new EC2ElasticIpAssociation("bastion-address", {
  config: {
    AllocationId: address.outputRef("AllocationId"),
    InstanceId: bastion.outputRef("InstanceId"),
  },
});
```

Set exactly one of `InstanceId` and `NetworkInterfaceId`. An instance with several network interfaces needs `NetworkInterfaceId`. `PrivateIpAddress` is optional, and chooses between several private addresses of an interface. All parameters are fixed. The outputs are `AssociationId` and `PublicIp`.

**Deploy never takes an address away from something that uses it.** It fails in these two cases, so disassociate the old address first:

- The Elastic IP already belongs to an instance or a network interface.
- The instance, the interface or the private address already has another Elastic IP.

If a deploy is interrupted while it creates the association, the next deploy fails for the same reason. Disassociate the address in EC2, and deploy again.

If you destroy the association, the instance loses the public address, and you keep the address.

### Permissions of instances

Deploy needs these permissions of `ec2`, and `CreateTags` and `DeleteTags` for tags:

| Class                     | Permissions                                                                                                                                                                                                                                                                                                                                          |
| :------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EC2LaunchTemplate`       | `CreateLaunchTemplate`, `CreateLaunchTemplateVersion`, `ModifyLaunchTemplate`, `DescribeLaunchTemplates`, `DescribeLaunchTemplateVersions`, `DeleteLaunchTemplate`, `DeleteLaunchTemplateVersions`                                                                                                                                                   |
| `EC2Instance`             | `RunInstances`, `DescribeInstances`, `DescribeInstanceAttribute`, `ModifyInstanceAttribute`, `TerminateInstances`. For the settings of the same names, `ModifyInstanceMetadataOptions`, `ModifyInstanceMaintenanceOptions`, `MonitorInstances`, `UnmonitorInstances`, `DescribeInstanceCreditSpecifications` and `ModifyInstanceCreditSpecification` |
| `EC2Volume`               | `CreateVolume`, `DescribeVolumes`, `DescribeVolumesModifications`, `ModifyVolume`, `DeleteVolume`. For `AutoEnableIO`, `DescribeVolumeAttribute` and `ModifyVolumeAttribute`                                                                                                                                                                         |
| `EC2ElasticIp`            | `AllocateAddress`, `DescribeAddresses`, `ReleaseAddress`                                                                                                                                                                                                                                                                                             |
| `EC2ElasticIpAssociation` | `AssociateAddress`, `DescribeAddresses`, `DisassociateAddress`                                                                                                                                                                                                                                                                                       |

An instance profile also needs `iam:PassRole` for its role. An image from Parameter Store also needs `ssm:GetParameters`.

## Untested resources

> **These resources are Untested, except for the [NAT gateway](#nat-gateway).** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them, and update the parameters that aren't fixed.

A **fixed** parameter can't change after the resource is created. Deploy can't see a change that someone made to it outside your code.

AWS assigns the ID of most of these resources. If a deploy is interrupted during a create, the next deploy can't find the resource and may create another, so look for the first one in EC2. For `EC2CustomerGateway`, `EC2VpnConnection`, `EC2VpcCidrBlockAssociation` and `EC2TransitGatewayVpcAttachment`, the next deploy fails instead when it finds the first one. These classes are exceptions, because your code sets what identifies them:

- `EC2TransitGatewayPrefixListReference`, `EC2TransitGatewayPolicyTableEntry` and `EC2PlacementGroup`
- `EC2DhcpOptionsAssociation`, `EC2TransitGatewayRouteTableAssociation`, `EC2ClientVpnRoute` and `EC2ClientVpnAuthorizationRule`
- `EC2VolumeAttachment`, `EC2NetworkAclEntry` and `EC2TransitGatewayRoute`
- `EC2RouteServerAssociation`, `EC2RouteServerPropagation` and `EC2SecurityGroupVpcAssociation`
- `EC2TransitGatewayRouteTablePropagation` and `EC2TransitGatewayMulticastGroupMember`
- `EC2SnapshotLock`, `EC2WindowsFastLaunch` and `EC2AwsNetworkPerformanceMetricSubscription`

For the classes in the last three groups, deploy first checks that the resource doesn't exist, and fails if it does. **If someone else creates the same resource between this check and the create, deploy takes it over.** A later destroy then deletes it.

For the second group, deploy fails if the VPC, the attachment or the endpoint already has such an entry, and never takes it over. So if a deploy is interrupted while it creates one, the next deploy fails too. Check that the entry is yours, delete it in AWS, and deploy again. For `EC2DhcpOptionsAssociation` and `EC2TransitGatewayRouteTableAssociation`, deploy reads the current state first. If someone else makes a change between this check and the create, deploy can overwrite it.

Every class takes `Tags`, which you can change in place, except `EC2NetworkInterfacePermission`, `EC2VpcEndpointConnectionNotification`, `EC2TransitGatewayPrefixListReference`, `EC2TransitGatewayPolicyTableEntry`, `EC2ClientVpnTargetNetwork`, `EC2ElasticIpAssociation`, `EC2VpcCidrBlockAssociation` and the classes in the last five groups above. The output is the ID of the resource, such as `TrafficMirrorTargetId`.

Deploy waits until AWS has created, changed or deleted the resource, if AWS reports its state and the section of the class doesn't say otherwise.

**Some of these resources cost money while they exist**, such as transit gateway attachments, VPN connections, route server endpoints and VPN concentrators. Check the prices of AWS first.

### DHCP options and network ACL

This declares DNS settings and a network ACL, and lets the VPC of the shop use the DNS settings:

```ts [infra/network.ts]
import {
  EC2DhcpOptions,
  EC2DhcpOptionsAssociation,
  EC2NetworkAcl,
} from "@notation/aws/resources/ec2";

export const dns = new EC2DhcpOptions("shop-dns", {
  config: {
    DhcpConfigurations: [
      { Key: "domain-name", Values: ["shop.internal"] },
      { Key: "domain-name-servers", Values: ["AmazonProvidedDNS"] },
    ],
  },
});

export const shopDns = new EC2DhcpOptionsAssociation("shop-vpc-dns", {
  config: { VpcId, DhcpOptionsId: dns.outputRef("DhcpOptionsId") },
});

export const acl = new EC2NetworkAcl("shop-acl", { config: { VpcId } });
```

A VPC uses one set of DHCP options at a time. `VpcId` is fixed, and `DhcpOptionsId` can change in place. Running instances get the new options when they renew their DHCP lease.

**Deploy only replaces the options that AWS gives to a new VPC.** It fails if the VPC uses other options, because someone chose them. AWS doesn't mark its own set, so deploy recognizes it by its content: no tags, the DNS servers `AmazonProvidedDNS`, and the domain name of the region, such as `eu-west-2.compute.internal`.

**Destroying the association sets the options of the VPC to `default`, and doesn't bring back the set from before.** AWS's documentation disagrees on whether `default` means AWS's default set or no options. Without options, instances might not get a DNS server, so check the VPC afterwards. Destroy leaves the VPC alone if it uses other options by then.

Notation can't yet use the network ACL for a subnet. Associate it outside Notation, and undo this before you destroy it.

**A new network ACL denies all traffic.** Add [entries](#network-acl-entry) to it before you associate a subnet.

### Network ACL entry

A network ACL entry allows or denies traffic in one direction. This one lets HTTPS requests in:

```ts [infra/network.ts]
import { EC2NetworkAclEntry } from "@notation/aws/resources/ec2";

export const httpsIn = new EC2NetworkAclEntry("shop-acl-https-in", {
  config: {
    NetworkAclId: acl.outputRef("NetworkAclId"),
    Egress: false,
    RuleNumber: 100,
    Protocol: "6",
    RuleAction: "allow",
    CidrBlock: "0.0.0.0/0",
    PortRange: { From: 443, To: 443 },
  },
});
```

| Parameter                    | Description                                                                                                                          |
| :--------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| `NetworkAclId`               | Required and fixed                                                                                                                   |
| `Egress`                     | Required and fixed. `true` for traffic that leaves the subnet                                                                        |
| `RuleNumber`                 | Required and fixed. From `1` to `32766`. EC2 checks the lowest number first, and stops at the first entry that matches               |
| `Protocol`                   | Required. The number as text, such as `"6"` for TCP, `"17"` for UDP, `"1"` for ICMP or `"58"` for ICMPv6. `"-1"` means all protocols |
| `RuleAction`                 | Required. `"allow"` or `"deny"`                                                                                                      |
| `CidrBlock`, `Ipv6CidrBlock` | Set exactly one                                                                                                                      |
| `PortRange`                  | Required for TCP and UDP, and not allowed for others                                                                                 |
| `IcmpTypeCode`               | Required for ICMP and ICMPv6, such as `{ Type: -1, Code: -1 }` for all. Not allowed for others                                       |

**A network ACL doesn't remember connections.** So you also need an outgoing entry for the answers, which go to ports from `1024` to `65535`.

Deploy fails if the ACL already has an entry with the number in that direction. **A changed or removed entry takes effect at once**, and can cut off the traffic of the whole subnet.

### VPC CIDR block association

This gives the VPC of the shop a second range, for when its first one is full:

```ts [infra/network.ts]
import { EC2VpcCidrBlockAssociation } from "@notation/aws/resources/ec2";

export const more = new EC2VpcCidrBlockAssociation("shop-more-addresses", {
  config: { VpcId, CidrBlock: "10.1.0.0/16" },
});
```

An association adds one range, which is either IPv4 or IPv6. All parameters are fixed:

| Parameter                                                      | Description                              |
| :------------------------------------------------------------- | :--------------------------------------- |
| `VpcId`                                                        | Required                                 |
| `CidrBlock`                                                    | An IPv4 range of your choice             |
| `Ipv4IpamPoolId`, `Ipv4NetmaskLength`                          | An IPv4 range from an [IPAM pool](#ipam) |
| `AmazonProvidedIpv6CidrBlock`                                  | `true` asks Amazon for an IPv6 range     |
| `Ipv6CidrBlock`, `Ipv6Pool`, `Ipv6CidrBlockNetworkBorderGroup` | An IPv6 range of your own                |
| `Ipv6IpamPoolId`, `Ipv6NetmaskLength`                          | An IPv6 range from an IPAM pool          |

The outputs are `AssociationId` and `AssociatedCidrBlock`, which is the range that the VPC got. Deploy fails if the VPC already has the range. AWS can give a range that it chose to someone else after you destroy the association, and destroy warns about this. Delete the subnets in the range first.

For a subnet in the new range, use a dependency in your code, such as `CidrBlock: more.outputRef("AssociatedCidrBlock")`, so that deploy adds the range first.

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

### Flow log

A flow log records who connects to whom, but not the content. This one writes the rejected connections of the shop's VPC to a log group:

```ts [infra/network.ts]
import { EC2FlowLog } from "@notation/aws/resources/ec2";

export const rejected = new EC2FlowLog("shop-rejected", {
  config: {
    ResourceId: VpcId,
    ResourceType: "VPC",
    TrafficType: "REJECT",
    LogDestinationType: "cloud-watch-logs",
    LogGroupName: "shop-vpc",
    DeliverLogsPermissionArn: "arn:aws:iam::123456789012:role/shop-flow-logs",
    MaxAggregationInterval: 600,
  },
});
```

Every parameter except `Tags` is fixed. For other settings, declare another flow log and remove the old one. AWS charges for the records.

| Parameter                                             | Description                                                                                        |
| :---------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| `ResourceId`, `ResourceType`                          | Required. What to record, such as a `"VPC"`, a `"Subnet"` or a `"NetworkInterface"`                |
| `TrafficType`                                         | `"ACCEPT"`, `"REJECT"` or `"ALL"`. Leave it out for a transit gateway                              |
| `LogDestinationType`                                  | `"cloud-watch-logs"`, `"s3"` or `"kinesis-data-firehose"`                                          |
| `LogGroupName` or `LogDestination`                    | The name of a log group, or the ARN of a log group, bucket or Firehose stream                      |
| `DeliverLogsPermissionArn`, `DeliverCrossAccountRole` | The roles that write the records                                                                   |
| `LogFormat`                                           | The fields of a record, such as `"${srcaddr} ${dstaddr}"`. Use plain quotes, not a template string |
| `MaxAggregationInterval`                              | The most seconds that a record covers, `60` or `600`                                               |
| `DestinationOptions`                                  | The file format and the folders in S3                                                              |
| `TagFieldSpecifications`                              | The tags of resources that the records include                                                     |

**Deploy succeeds even if EC2 can't write the records.** Check the output `DeliverLogsStatus` of a later deploy, which is `"FAILED"` in this case, and `DeliverLogsErrorMessage`.

Destroying the flow log stops the recording, and keeps the records and their destination. Deploy fails if the resource already has a flow log with the same settings.

### VPC endpoint service

An endpoint service, also called AWS PrivateLink, lets other VPCs and accounts reach a service behind your load balancer without the internet. They connect with a [VPC endpoint](#vpc-endpoint). This one offers a [Network Load Balancer](./elastic-load-balancing-v2.md), and lets one other account ask for a connection:

```ts [infra/private-link.ts]
import { EC2VpcEndpointService } from "@notation/aws/resources/ec2";

export const orders = new EC2VpcEndpointService("orders", {
  config: {
    NetworkLoadBalancerArns: [loadBalancer.outputRef("LoadBalancerArn")],
    AllowedPrincipals: ["arn:aws:iam::123456789012:root"],
  },
});
```

| Parameter                                            | Description                                                                                                         |
| :--------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `NetworkLoadBalancerArns`, `GatewayLoadBalancerArns` | Set exactly one, with at least one ARN                                                                              |
| `AllowedPrincipals`                                  | The ARNs of the accounts, users and roles that may connect. Default `[]`, which means nobody. Deploy removes others |
| `AcceptanceRequired`                                 | Whether you have to accept each connection. Default `true`                                                          |
| `PrivateDnsName`                                     | A domain name of yours that leads to the service                                                                    |
| `SupportedIpAddressTypes`                            | `"ipv4"`, `"ipv6"` or both                                                                                          |
| `SupportedRegions`                                   | Other regions whose VPCs may connect                                                                                |
| `PayerResponsibility`                                | `"ServiceOwner"` means that you pay for the endpoints of others. It can't be removed from your code                 |

**`AllowedPrincipals: ["*"]` lets every AWS account find the service.** With `AcceptanceRequired: false`, everyone can then also connect to it.

The outputs are `ServiceId`, `ServiceName`, `BaseEndpointDnsNames` and `PrivateDnsNameConfiguration`. Consumers need the `ServiceName`. For a `PrivateDnsName`, create the DNS record in `PrivateDnsNameConfiguration`, and then start the verification in EC2, because deploy doesn't start it.

Deploy ignores `SupportedIpAddressTypes` and `SupportedRegions` when you leave them out. It lists the region of the service itself in neither drift nor changes, unless it is in your code. Deploy doesn't accept or reject connections.

**If you destroy the service, its name is gone**, and a new service gets another one. EC2 refuses to delete a service that still has connections, so reject them first.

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
  },
});
```

**Deploy only sends the request.** The owner of the other VPC has to accept it within 7 days, also if both VPCs are in your account. Deploy doesn't wait for this, and doesn't report why a request failed, was rejected or has expired. Check the status in AWS, and then add routes on both sides.

A connection that AWS lists as `deleted` counts as missing, and so does a request that failed, was rejected or has expired. **The next deploy then sends a new request**, also if the other owner has rejected the last one. Destroy waits until the connection is gone.

Set `PeerOwnerId` and `PeerRegion` for a VPC in another account or region. Notation doesn't manage the options of either side, such as DNS resolution between the VPCs or multipath resilience, because AWS accepts them only once the connection is active.

### Gateways

- `EC2CarrierGateway` takes the `VpcId` of a VPC with a subnet in a Wavelength Zone.
- `EC2EgressOnlyInternetGateway` lets instances open IPv6 connections to the internet, which can't open any to them. It takes `VpcId`, which is fixed. Declare an [`EC2Route`](#route) with its ID and the range `::/0` for each route table that should use it.
- `EC2VpnGateway` takes `Type: "ipsec.1"`, and optionally `AmazonSideAsn` and `AvailabilityZone`. Attach it to a VPC outside Notation, and detach it before you destroy it.
- `EC2VpnConcentrator` takes `Type: "ipsec.1"` and `TransitGatewayId`.

### VPN connection

A Site-to-Site VPN connection links your office or data center to AWS with two encrypted tunnels. A customer gateway tells AWS about the device on your side. This connects an office to the [transit gateway](#transit-gateway) `hub`:

```ts [infra/vpn.ts]
import {
  EC2CustomerGateway,
  EC2VpnConnection,
} from "@notation/aws/resources/ec2";

const office = new EC2CustomerGateway("office", {
  config: { Type: "ipsec.1", IpAddress: "192.0.2.1", BgpAsn: 65000 },
});

export const vpn = new EC2VpnConnection("office-vpn", {
  config: {
    Type: "ipsec.1",
    CustomerGatewayId: office.outputRef("CustomerGatewayId"),
    TransitGatewayId: hub.outputRef("TransitGatewayId"),
  },
});
```

**Notation never takes, shows or stores the pre-shared keys of the tunnels.** AWS makes them, and your device needs them. Download the configuration of the connection in the AWS console, or set `PreSharedKeyStorage: "SecretsManager"` and read the secret whose ARN is the output `PreSharedKeyArn`. `TunnelOptions` refuses a `PreSharedKey`.

**Customer gateway:** needs `IpAddress`, `CertificateArn` or both. `BgpAsn`, `BgpAsnExtended` for numbers from 2147483648, and `DeviceName` are optional. Only `Tags` can change. For a device with another address, declare a second customer gateway, and then change the `CustomerGatewayId` of the connection.

These are the parameters of `EC2VpnConnection`:

| Parameter                                                                                                    | Description                                                                                       |
| :----------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| `Type`                                                                                                       | Required and fixed. `"ipsec.1"`                                                                   |
| `CustomerGatewayId`                                                                                          | Required                                                                                          |
| `VpnGatewayId`, `TransitGatewayId`                                                                           | The AWS side. Set at most one                                                                     |
| `VpnConcentratorId`                                                                                          | Fixed. The [concentrator](#gateways) of the connection                                            |
| `LocalIpv4NetworkCidr`, `RemoteIpv4NetworkCidr`, `LocalIpv6NetworkCidr`, `RemoteIpv6NetworkCidr`             | The ranges on your side, which is the local one, and on the AWS side                              |
| `TunnelBandwidth`                                                                                            | `"standard"` or `"large"`                                                                         |
| `StaticRoutesOnly`                                                                                           | Fixed. `true` for a device without BGP                                                            |
| `PreSharedKeyStorage`                                                                                        | Fixed. Where AWS keeps the keys                                                                   |
| `EnableAcceleration`, `TunnelInsideIpVersion`, `OutsideIpAddressType`, `TransportTransitGatewayAttachmentId` | Fixed                                                                                             |
| `TunnelOptions`                                                                                              | Fixed. The settings of up to two tunnels, such as `StartupAction`, `IKEVersions` and `LogOptions` |

**A change can interrupt the tunnels for some minutes.** Deploy changes the gateway, the customer gateway and the other settings one after the other, and waits for each. You can change these settings, but not remove one.

`TunnelOptions` is fixed because AWS doesn't say whether a change of a tunnel keeps the settings that it leaves out, such as the key. Change a tunnel in the AWS console. Notation doesn't manage the static routes of a connection either.

The outputs are `VpnConnectionId`, `TunnelAddresses` and `PreSharedKeyArn`. **If you destroy the connection, its addresses and keys are gone.** A new one gets others, so you have to configure your device again.

EC2 doesn't make a second customer gateway or VPN connection with the same settings, but returns the first. Deploy fails then, because it doesn't take over an existing resource. AWS charges for each hour of a VPN connection.

### NAT gateway

`EC2NatGateway` was tested on AWS as a public zonal gateway. A regional gateway and a private one are untested.

A NAT gateway lets instances without a public address connect to the internet. Create its [Elastic IP address](#elastic-ip) first:

```ts [infra/nat.ts]
import { EC2NatGateway } from "@notation/aws/resources/ec2";

export const nat = new EC2NatGateway("shop-nat", {
  config: {
    SubnetId: subnet.outputRef("SubnetId"),
    AllocationId: "eipalloc-0a1b2c3d4e5f67890",
  },
});
```

**AWS bills a NAT gateway for every hour that it exists**, and for its traffic. Destroying it keeps the Elastic IP address, which AWS also bills. Routes to the gateway stay too, and drop their traffic.

Every parameter except `Tags` is fixed. Deploy refuses a change, because replacing the gateway would cut off the subnets that use it. Declare another gateway with its own ID, move the routes to it, and then remove the old one.

| Parameter                                                                                 | Description                                              |
| :---------------------------------------------------------------------------------------- | :------------------------------------------------------- |
| `AvailabilityMode`                                                                        | `"zonal"` or `"regional"`                                |
| `ConnectivityType`                                                                        | `"public"` or `"private"`                                |
| `SubnetId`                                                                                | The subnet of a zonal gateway                            |
| `VpcId`                                                                                   | The VPC of a regional gateway                            |
| `AllocationId`                                                                            | The Elastic IP address of a public zonal gateway         |
| `AvailabilityZoneAddresses`                                                               | The zones and Elastic IP addresses of a regional gateway |
| `PrivateIpAddress`                                                                        | The private address of the gateway                       |
| `SecondaryAllocationIds`, `SecondaryPrivateIpAddresses`, `SecondaryPrivateIpAddressCount` | More addresses                                           |

### Security group in another VPC

`EC2SecurityGroupVpcAssociation` makes a security group available to a second VPC in the same region. It takes `GroupId` and `VpcId`, which are both fixed. Before you destroy it, remove the security group from the network interfaces in that VPC.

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

Two more classes connect the route server to your network. Their parameters are required and fixed:

- `EC2RouteServerAssociation` takes `RouteServerId` and `VpcId`. Create it before you add a propagation in that VPC.
- `EC2RouteServerPropagation` takes `RouteServerId` and `RouteTableId`. **Destroying it removes the routes that the table learned from the route server.**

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
- **Route:** takes `TransitGatewayRouteTableId` and `DestinationCidrBlock`, an IPv4 or IPv6 range, which are both fixed. Set either `TransitGatewayAttachmentId` or `Blackhole: true`, which drops the traffic. Deploy changes the target in place. It manages only static routes, and leaves the ones that an attachment adds.
- **Policy table:** takes `TransitGatewayId`.
- **Policy table entry:** `TransitGatewayPolicyTableId` and `PolicyRuleNumber`, such as `"10"`, are fixed. `PolicyRule` and `TargetRouteTableId` can change. If each deploy plans the same change of `PolicyRule`, AWS has filled in members that you left out, so add them to your code.
- **Route table propagation:** takes `TransitGatewayRouteTableId` and `TransitGatewayAttachmentId`, and optionally `TransitGatewayRouteTableAnnouncementId`. All are fixed. An attachment can add its routes to several tables.
- **Route table association:** takes `TransitGatewayRouteTableId` and `TransitGatewayAttachmentId`, which are both fixed. It chooses the table for the traffic that comes from the attachment.

An attachment has one associated table at most. **Deploy fails if the attachment already has one**, because AWS doesn't document whether a second association replaces the first. By default, a transit gateway associates each new attachment with its default route table. Turn off default route table association on the gateway, or disassociate the attachment, before you deploy. After you destroy the association, the traffic from the attachment has no route table.

Deploy fails if the route, the prefix list reference or the policy table entry already exists.

### Transit gateway attachments

- **Peering attachment:** takes `TransitGatewayId`, `PeerTransitGatewayId`, `PeerAccountId` and `PeerRegion`. The owner of the peer has to accept it, and deploy doesn't wait for this. Notation doesn't manage its `Options`, such as dynamic routing.
- **Connect attachment:** takes `TransportTransitGatewayAttachmentId` and `Options: { Protocol: "gre" }`. The output is `TransitGatewayAttachmentId`.
- **Connect peer:** takes `TransitGatewayAttachmentId`, `PeerAddress` and `InsideCidrBlocks`, and optionally `TransitGatewayAddress` and `BgpOptions`.
- **Multicast domain:** takes `TransitGatewayId`, and optionally `Options`.
- **Multicast group member:** takes `TransitGatewayMulticastDomainId`, `GroupIpAddress` and `NetworkInterfaceId`, which are all fixed. The group address must be an IPv4 address from `224.0.0.0` to `239.255.255.255`.
- **Metering policy:** takes `TransitGatewayId`, and optionally `MiddleboxAttachmentIds`. Both are fixed. A transit gateway can have one metering policy.

### Volume attachment

This attaches the [volume](#volume) of the shop to an [instance](#instance) in the same Availability Zone:

```ts [infra/data.ts]
import { EC2VolumeAttachment } from "@notation/aws/resources/ec2";

export const dataDisk = new EC2VolumeAttachment("shop-data-disk", {
  config: {
    VolumeId: data.outputRef("VolumeId"),
    InstanceId: bastion.outputRef("InstanceId"),
    Device: "/dev/sdh",
  },
});
```

`VolumeId`, `InstanceId` and `Device` are required. `EbsCardIndex` is optional. All are fixed. The output `DeleteOnTermination` says whether EC2 deletes the volume together with the instance. Create the file system and mount the volume on the instance yourself.

**Unmount the volume on the instance before you destroy the attachment.** Otherwise data that the instance hasn't written yet gets lost. Deploy never forces the volume off an instance. If the volume is still in use, deploy stops and asks you to unmount it. So destroying an instance together with its attachment also needs this step.

Deploy fails if the volume is already attached to the instance.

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

### Machine image

A machine image (AMI) has a snapshot of each volume of an instance, and you can start other instances from it. This makes an image of a web server:

```ts [infra/image.ts]
import { EC2Image } from "@notation/aws/resources/ec2";

export const webImage = new EC2Image("web-image", {
  config: {
    InstanceId: "i-0a1b2c3d4e5f67890",
    Name: "web-2027-01",
    Description: "Web server with nginx",
  },
});
```

**Deploy doesn't reboot the instance**, although EC2 would do so by default. The image then lacks data that the instance still has in its memory, and its files can be inconsistent. Set `NoReboot: false` to let EC2 reboot the instance first. Only the create uses this setting, so a later change does nothing.

Deploy makes the image once, and never updates its content. For a newer image, declare another one with a new ID and a new `Name`. If a deploy is interrupted while it asks EC2 for the image, the next deploy fails because the name is taken. Deregister that image in EC2, or choose another name.

| Parameter                                                     | Description                                                                                       |
| :------------------------------------------------------------ | :------------------------------------------------------------------------------------------------ |
| `InstanceId`                                                  | Required and fixed. The instance to copy                                                          |
| `Name`                                                        | Required and fixed. Deploy fails if the account already has an image with this name in the region |
| `Description`                                                 | Can change, but can't be removed                                                                  |
| `NoReboot`                                                    | `true` by default                                                                                 |
| `SnapshotLocation`, `BootModeOverride`, `BlockDeviceMappings` | Fixed. Where the snapshots go, the boot mode, and other settings for the volumes                  |
| `DeprecationTime`                                             | When EC2 stops showing the image to others, in whole minutes, such as `"2028-01-31T00:00:00Z"`    |
| `LaunchPermissions`                                           | Who else can use the image, such as `[{ UserId: "111122223333" }]`                                |

**Whoever has a launch permission can read everything on the volumes of the image**, and `[{ Group: "all" }]` makes it public. If you set `LaunchPermissions`, deploy removes every permission that isn't in the list. If you leave it out, deploy doesn't look at the permissions. To stop sharing, set it to `[]` instead of removing it.

**If you destroy the image or remove it from your code, nobody can start new instances from it.** Running instances go on. EC2 keeps the snapshots and charges for them, so delete the snapshots that the output `SnapshotIds` lists if you don't need them. A retention rule of the Recycle Bin can keep the image for a while.

The other outputs are `ImageId` and `State`. Someone can disable an image in EC2, which also removes its launch permissions. Deploy then keeps the image as it is, with the state `"disabled"`.

Notation can't copy an image, or register one from a snapshot. It doesn't manage the protection against deregistration, because AWS doesn't document how to read it. You can turn this protection on in EC2, and a destroy then fails.

### Snapshot lock

A lock prevents anyone from deleting a snapshot until the lock expires or is removed:

```ts [infra/backup.ts]
import { EC2SnapshotLock } from "@notation/aws/resources/ec2";

export const keep = new EC2SnapshotLock("orders-lock", {
  config: {
    SnapshotId: beforeMigration.outputRef("SnapshotId"),
    LockMode: "governance",
    LockDuration: 30,
  },
});
```

**Nobody can remove a `"compliance"` lock after its cooling-off period.** You then can't delete the snapshot, and you pay for it until the lock expires. Use `"governance"` unless a regulation requires the other mode.

| Parameter        | Description                                                                                                       |
| :--------------- | :---------------------------------------------------------------------------------------------------------------- |
| `SnapshotId`     | Required and fixed                                                                                                |
| `LockMode`       | Required. `"governance"` or `"compliance"`. Deploy can't see a change that was made outside your code             |
| `LockDuration`   | Required. 1 to 36,500 days                                                                                        |
| `CoolOffPeriod`  | 1 to 72 hours in which you can still remove a `"compliance"` lock. Can't be removed from your code once it is set |
| `ExpirationDate` | Leave this out. It is another way to set the end of the lock, and the class always sends `LockDuration`           |

After the cooling-off period, you can only extend a compliance lock. Deploy doesn't renew a lock that has expired. If you destroy a governance lock, the snapshot stays, but it can be deleted again.

### Windows fast launch

`EC2WindowsFastLaunch` keeps snapshots ready, so that instances of a Windows image start faster:

```ts [infra/windows.ts]
import { EC2WindowsFastLaunch } from "@notation/aws/resources/ec2";

export const windows = new EC2WindowsFastLaunch("windows", {
  config: {
    ImageId: "ami-0a1b2c3d4e5f67890",
    ResourceType: "snapshot",
    SnapshotConfiguration: { TargetResourceCount: 5 },
    MaxParallelLaunches: 6,
  },
});
```

These four parameters are required, and only `ImageId` is fixed. `MaxParallelLaunches` is at least 6. AWS starts temporary instances to make the snapshots, and bills both. Destroying the resource deletes the snapshots, but not the image.

`LaunchTemplate` has a `Version` and a `LaunchTemplateId` or `LaunchTemplateName`. You can't remove it once it is set. If each deploy plans the same change of `LaunchTemplate`, AWS has filled in the member that you left out. Run `notation plan` after the first deploy to check this, because each such deploy enables fast launch again.

### Image usage report

`EC2ImageUsageReport` takes `ImageId` and `ResourceTypes`, such as `[{ ResourceType: "ec2:Instance" }]`, and optionally `AccountIds`. AWS deletes a report after 30 days, and the next deploy then makes a new one. Remove the report from your code when you no longer need it.

### Public IPv4 pool

The pool of `EC2PublicIpv4Pool` is empty. Add your address ranges outside Notation, and remove them before you destroy the pool. `NetworkBorderGroup` is optional. Deploy doesn't send it when it deletes the pool, so if AWS refuses the delete, delete the pool in AWS.

### Network analysis

- `EC2NetworkInsightsPath` takes `Source` and `Protocol`, and optionally `Destination`, `SourceIp`, `DestinationIp`, `DestinationPort`, `FilterAtSource` and `FilterAtDestination`.
- `EC2NetworkInsightsAccessScope` takes `MatchPaths` and `ExcludePaths`.
- `EC2NetworkInsightsAnalysis` analyses a path once. It takes `NetworkInsightsPathId`, and optionally `AdditionalAccounts`, `FilterInArns` and `FilterOutArns`.
- `EC2NetworkInsightsAccessScopeAnalysis` analyses an access scope once. It takes `NetworkInsightsAccessScopeId`.

Deploy starts an analysis when it creates one of the last two classes, and doesn't wait for the result. Read the result in AWS. Later deploys don't run it again, so declare another one with a new ID for that. **AWS charges for each analysis**, and deleting one deletes its result.

### Managed prefix list

A prefix list is a named set of address ranges. Security groups and route tables can use its ID instead of each range, so a new office needs only one change:

```ts [infra/offices.ts]
import { EC2ManagedPrefixList } from "@notation/aws/resources/ec2";

export const offices = new EC2ManagedPrefixList("offices", {
  config: {
    PrefixListName: "offices",
    AddressFamily: "IPv4",
    MaxEntries: 10,
    Entries: [
      { Cidr: "192.0.2.0/24", Description: "London" },
      { Cidr: "198.51.100.0/24", Description: "Berlin" },
    ],
  },
});
```

| Parameter        | Description                                                                                                                            |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `PrefixListName` | Required                                                                                                                               |
| `AddressFamily`  | Required and fixed. `"IPv4"` or `"IPv6"`                                                                                               |
| `MaxEntries`     | Required. **Each security group that uses the list counts this number towards its limit of rules**, also if the list has fewer entries |
| `Entries`        | Up to 100 ranges, each with an optional `Description`. Deploy removes others                                                           |

Deploy leaves the entries alone if you leave out `Entries`, such as for a list that [IPAM keeps up to date](#ipam-prefix-list-target). Destroy then warns that the entries aren't in your code.

**Deploy removes a range and adds it again to change its description.** Traffic for the range can be blocked for some seconds. Each other change of the entries is one new version of the list.

The outputs are `PrefixListId` and `PrefixListArn`. EC2 refuses to delete a list that is in use.

### IPAM prefix list target

`EC2IpamPrefixListResolverTarget` tells an IPAM prefix list resolver which managed prefix list to keep up to date. Notation has classes for the [resolver](#ipam) and the [prefix list](#managed-prefix-list). Leave `Entries` out of the prefix list, because deploy refuses to change entries that IPAM manages.

| Parameter                                                      | Description                                                        |
| :------------------------------------------------------------- | :----------------------------------------------------------------- |
| `IpamPrefixListResolverId`, `PrefixListId`, `PrefixListRegion` | Required and fixed                                                 |
| `TrackLatestVersion`                                           | Required. Whether to follow the latest version                     |
| `DesiredVersion`                                               | The version to use. Can't be removed from your code once it is set |

AWS doesn't document whether it reports a `DesiredVersion` that you didn't set. If it does, deploy refuses to go on, and asks you to set it.

### Network performance metrics

`EC2AwsNetworkPerformanceMetricSubscription` sends the latency between two places in AWS's network to CloudWatch. All parameters are required and fixed:

```ts [infra/latency.ts]
import { EC2AwsNetworkPerformanceMetricSubscription } from "@notation/aws/resources/ec2";

export const latency = new EC2AwsNetworkPerformanceMetricSubscription(
  "latency",
  {
    config: {
      Source: "eu-west-1",
      Destination: "us-east-1",
      Metric: "aggregate-latency",
      Statistic: "p50",
    },
  },
);
```

`Source` and `Destination` are Regions or Availability Zone IDs, such as `"use1-az1"`. CloudWatch bills the metrics.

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

### Network interface

A network interface has the addresses and security groups of an instance. One that you declare keeps them when it moves to another instance:

```ts [infra/network.ts]
import { EC2NetworkInterface } from "@notation/aws/resources/ec2";

export const appliance = new EC2NetworkInterface("shop-appliance", {
  config: {
    SubnetId: subnet.outputRef("SubnetId"),
    PrivateIpAddress: "10.0.1.10",
    Groups: [web.outputRef("GroupId")],
  },
});
```

| Parameter                                                                                  | Description                                                                                                                           |
| :----------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `SubnetId`                                                                                 | Required and fixed                                                                                                                    |
| `PrivateIpAddress`                                                                         | Fixed. The primary address. EC2 chooses one if you leave it out                                                                       |
| `SecondaryPrivateIpAddresses`, `Ipv4Prefixes`, `Ipv6Addresses`, `Ipv6Prefixes`             | More addresses and ranges. Deploy removes others of the same kind, but leaves a kind alone if you leave it out                        |
| `SecondaryPrivateIpAddressCount`, `Ipv4PrefixCount`, `Ipv6AddressCount`, `Ipv6PrefixCount` | Fixed. How many EC2 chooses, instead of the list above                                                                                |
| `Groups`                                                                                   | The security groups. By default the default group of the VPC                                                                          |
| `Description`                                                                              | A text of your own                                                                                                                    |
| `SourceDestCheck`                                                                          | Whether EC2 drops traffic that is neither from nor to the interface. Default `true`. Set `false` for an appliance that routes traffic |
| `EnablePrimaryIpv6`                                                                        | Only `true`. Makes an IPv6 address the primary one, which can't be undone                                                             |
| `ConnectionTrackingSpecification`                                                          | After how many seconds idle connections end                                                                                           |
| `InterfaceType`                                                                            | Fixed. `"efa"`, `"efa-only"` or `"trunk"`                                                                                             |

You can change `Description`, `Groups`, `EnablePrimaryIpv6` and `ConnectionTrackingSpecification`, but not remove them. Deploy adds new addresses before it removes old ones. It never takes an address from another interface, so EC2 refuses an address that is in use.

The outputs are `NetworkInterfaceId`, `PrivateIpAddress`, `MacAddress`, `PrivateDnsName`, `VpcId` and `AvailabilityZone`. Notation doesn't attach the interface to an instance, give it a public address, or manage its public DNS name.

**If you destroy the interface, its addresses are free for others.** Deploy refuses this while the interface is attached, so detach it first.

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

| Parameter                    | Description                                                                         |
| :--------------------------- | :---------------------------------------------------------------------------------- |
| `TotalTargetCapacity`        | Required. The number of capacity units to reserve                                   |
| `EndDate`                    | Required. When the fleet expires. Notation can't manage a fleet without an end date |
| `InstanceTypeSpecifications` | Fixed. The instance types to reserve, and how many units each counts for            |
| `AllocationStrategy`         | Fixed. How EC2 chooses among the instance types                                     |
| `InstanceMatchCriteria`      | Fixed. `"open"`                                                                     |
| `Tenancy`                    | Fixed. `"default"`                                                                  |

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

These classes belong to a secondary network too:

- `EC2SecondaryNetworkAcl` takes `SecondaryNetworkId`, and optionally `AddressType`. Notation doesn't manage its rules.
- `EC2SecondaryNetworkAclAssociation` takes `SecondaryNetworkAclId` and `SecondarySubnetId`.
- `EC2VirtualEdgeNetworkRouteServerPeer` takes `SecondarySubnetId`, `AmazonSideAsn` and `BgpOptions`, and optionally `Ipv4PeerAddressRange`, `Ipv6PeerAddressRange` and `RouteServerEndpoint`.

Every parameter except `Tags` is fixed.

### Virtual edge network gateway

A virtual edge network gateway routes the traffic of a secondary network with the type `"virtual-edge"`. Every parameter except `Tags` is fixed. Deploy waits until each resource is ready, and until it is deleted.

| Class                                               | Parameters                                                                                                                                                           |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EC2VirtualEdgeNetworkGateway`                      | `SecondaryNetworkId` is required                                                                                                                                     |
| `EC2VirtualEdgeNetworkGatewayRouteTable`            | `VirtualEdgeNetworkGatewayId` is required. `AddressType` is `"ipv4"` or `"ipv6"`                                                                                     |
| `EC2VirtualEdgeNetworkGatewayRouteTableAssociation` | `VirtualEdgeNetworkGatewayRouteTableId` and `SecondarySubnetId` are required. `BgpOptions` has `RoutePropagationEnabled`, and `RouteFilter` with a `MaxPrefixLength` |

Notation has no class for the addresses that the gateway may advertise.

### Local gateway

A local gateway connects an AWS Outpost to your network on premises. AWS creates the gateway itself. Every parameter except `Tags` is fixed.

| Class                                                       | Parameters                                                                                                                                                                             |
| :---------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EC2LocalGatewayRouteTable`                                 | `LocalGatewayId` is required. `Mode` is `"direct-vpc-routing"` or `"coip"`                                                                                                             |
| `EC2LocalGatewayRouteTableVpcAssociation`                   | `LocalGatewayRouteTableId` and `VpcId` are required                                                                                                                                    |
| `EC2LocalGatewayVirtualInterfaceGroup`                      | `LocalGatewayId` is required. `LocalBgpAsn` or `LocalBgpAsnExtended` is the local BGP number                                                                                           |
| `EC2LocalGatewayVirtualInterface`                           | `LocalGatewayVirtualInterfaceGroupId`, `OutpostLagId`, `Vlan`, `LocalAddress` and `PeerAddress` are required. `PeerBgpAsn` or `PeerBgpAsnExtended` is the BGP number of the other side |
| `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation` | `LocalGatewayRouteTableId` and `LocalGatewayVirtualInterfaceGroupId` are required                                                                                                      |

Notation has no class for the routes in a local gateway route table. Deploy waits until an interface or an interface group is deleted, but not until a route table or an association is.

### Transit gateway

This declares a transit gateway with AWS's default settings:

```ts [infra/network.ts]
import { EC2TransitGateway } from "@notation/aws/resources/ec2";

export const hub = new EC2TransitGateway("hub", {
  config: { Description: "Connects the networks of the shop" },
});
```

**Notation doesn't manage the `Options` of the gateway**, such as its ASN, DNS support and CIDR blocks. AWS doesn't say whether a change of some options keeps the others. Options that you set outside Notation might therefore be reset when you change `Description`, so check them afterwards. You can change `Description`, but not remove it.

Remove all attachments before you destroy the gateway.

### Transit gateway VPC attachment

This connects the VPC of the shop to the transit gateway:

```ts [infra/network.ts]
import { EC2TransitGatewayVpcAttachment } from "@notation/aws/resources/ec2";

export const shopToHub = new EC2TransitGatewayVpcAttachment("shop-to-hub", {
  config: {
    TransitGatewayId: hub.outputRef("TransitGatewayId"),
    VpcId,
    SubnetIds: [subnet.outputRef("SubnetId")],
  },
});
```

| Parameter                   | Description                                                                                                                                                            |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TransitGatewayId`, `VpcId` | Required and fixed                                                                                                                                                     |
| `SubnetIds`                 | Required. One subnet in each Availability Zone that uses the transit gateway. Deploy removes others                                                                    |
| `Options`                   | `DnsSupport`, `SecurityGroupReferencingSupport`, `Ipv6Support` and `ApplianceModeSupport`, each `"enable"` or `"disable"`. You can change an option, but not remove it |

The outputs are `TransitGatewayAttachmentId` and `State`. Add a [route](#route) to the transit gateway in the route tables of the VPC yourself.

If the transit gateway belongs to another account, its owner may have to accept the attachment. Deploy doesn't wait for this, and the `State` is then `pendingAcceptance`. Notation doesn't accept attachments, and doesn't manage the options for NAT gateways.

A VPC can have one attachment to a transit gateway, and deploy fails if it already has one. **If you destroy the attachment, its routes and its place in the route tables of the transit gateway are gone.** AWS charges for each hour of an attachment.

### Client VPN

A Client VPN endpoint lets people connect to your network with a VPN client on their device. It needs three more parts: a subnet that it reaches, a rule that says who can reach which addresses, and a route for each network outside the VPC. This gives one group of people access to the VPC of the shop, and adds a route to the internet:

```ts [infra/vpn.ts]
import {
  EC2ClientVpnAuthorizationRule,
  EC2ClientVpnEndpoint,
  EC2ClientVpnRoute,
  EC2ClientVpnTargetNetwork,
} from "@notation/aws/resources/ec2";

const vpn = new EC2ClientVpnEndpoint("staff-vpn", {
  config: {
    VpcId,
    ClientCidrBlock: "10.100.0.0/22",
    ServerCertificateArn:
      "arn:aws:acm:eu-west-2:123456789012:certificate/vpn-server",
    AuthenticationOptions: [
      {
        Type: "federated-authentication",
        FederatedAuthentication: {
          SAMLProviderArn: "arn:aws:iam::123456789012:saml-provider/staff",
        },
      },
    ],
    ConnectionLogOptions: { Enabled: true, CloudwatchLogGroup: "staff-vpn" },
  },
});
const ClientVpnEndpointId = vpn.outputRef("ClientVpnEndpointId");
const SubnetId = subnet.outputRef("SubnetId");

const network = new EC2ClientVpnTargetNetwork("staff-vpn-network", {
  config: { ClientVpnEndpointId, SubnetId },
});

export const shop = new EC2ClientVpnAuthorizationRule("staff-to-shop", {
  config: {
    ClientVpnEndpointId,
    TargetNetworkCidr: "10.0.0.0/16",
    AccessGroupId: "shop-staff",
  },
});

export const internet = new EC2ClientVpnRoute("staff-to-internet", {
  config: {
    ClientVpnEndpointId,
    DestinationCidrBlock: "0.0.0.0/0",
    TargetVpcSubnetId: SubnetId,
  },
});
internet.dependOn(network); // ← EC2 refuses a route through another subnet
```

People can't use the internet route yet, because no rule lets them reach `0.0.0.0/0`. AWS charges for each associated subnet and for each connection.

**If you destroy the endpoint or remove it from your code, everyone loses access.** A new endpoint has another DNS name, so each person needs a new configuration for their VPN client.

#### Endpoint

These parameters of `EC2ClientVpnEndpoint` are fixed:

| Parameter                                       | Description                                                                                                                                                 |
| :---------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthenticationOptions`                         | Required. How people prove who they are. The `Type` is `"certificate-authentication"`, `"directory-service-authentication"` or `"federated-authentication"` |
| `ClientCidrBlock`                               | The addresses for the clients, from a `/12` to a `/22`. They can't overlap those of the VPC or of a route                                                   |
| `TransportProtocol`                             | `"udp"` by default, or `"tcp"`                                                                                                                              |
| `EndpointIpAddressType`, `TrafficIpAddressType` | `"ipv4"` by default, `"ipv6"` or `"dual-stack"`                                                                                                             |
| `TransitGatewayConfiguration`                   | The transit gateway that the endpoint reaches, instead of `VpcId` and `SecurityGroupIds`                                                                    |

These can change in place:

| Parameter                                           | Description                                                                                                        |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| `ServerCertificateArn`                              | Required. The certificate of the endpoint in ACM                                                                   |
| `ConnectionLogOptions`                              | Required. Where the log of connections goes, or `{ Enabled: false }`                                               |
| `VpcId`, `SecurityGroupIds`                         | The VPC, and up to five groups for the connections to it. Can't be removed. A new `VpcId` needs `SecurityGroupIds` |
| `DnsServers`                                        | Up to two addresses. **A change disconnects everyone**                                                             |
| `SplitTunnel`                                       | `true` sends only the traffic for the routes through the VPN. `false` by default                                   |
| `VpnPort`                                           | `443` by default, or `1194`                                                                                        |
| `SessionTimeoutHours`, `DisconnectOnSessionTimeout` | `8`, `10`, `12` or `24` hours, and whether people have to connect again after that. `24` and `true` by default     |
| `ClientConnectOptions`                              | A Lambda function that decides who can connect. Off by default                                                     |
| `DevicePostureOptions`                              | The trust providers that check the devices. Off by default                                                         |
| `ClientRouteEnforcementOptions`                     | Whether the clients undo changes to their routes. Off by default                                                   |
| `ClientLoginBannerOptions`                          | A text that people see after they connect. Off by default                                                          |
| `SelfServicePortal`                                 | `"enabled"` by default, or `"disabled"`. Deploy can't read it, so it doesn't notice a change in AWS                |
| `Description`                                       | Can't be removed                                                                                                   |

If you remove a parameter that has a default, deploy sets the default. An update only sends the settings that you changed. **AWS doesn't document that the others stay as they are**, so check the endpoint after a change.

The outputs are `ClientVpnEndpointId`, `DnsName`, `SelfServicePortalUrl` and, with a transit gateway, `TransitGatewayAttachmentId`.

Notation doesn't manage the certificate revocation list of the endpoint or its authorization policy. If you use certificates, import the revocation list outside Notation. Until then, a stolen certificate goes on working.

#### Subnet, route and rule

Every parameter of these classes is fixed:

- `EC2ClientVpnTargetNetwork` takes `ClientVpnEndpointId` and `SubnetId`. Associate one subnet in each Availability Zone at most. Endpoints that use a transit gateway have no subnets, so they don't need this class.
- `EC2ClientVpnRoute` takes `ClientVpnEndpointId`, `DestinationCidrBlock` and `TargetVpcSubnetId`. Leave out `TargetVpcSubnetId` only for an endpoint that uses a transit gateway. EC2 adds the route for the VPC itself when you associate a subnet, so don't declare that one. Notation doesn't support the target `local`.
- `EC2ClientVpnAuthorizationRule` takes `ClientVpnEndpointId`, `TargetNetworkCidr`, and exactly one of `AccessGroupId` and `AuthorizeAllGroups: true`. The group is an ID in Active Directory or a name from your identity provider. **`AuthorizeAllGroups: true` lets in everyone who can connect**, and is the only choice for certificates.

Routes and rules also take a `Description`. Write each range as its first address, such as `10.0.0.0/16` and not `10.0.0.7/16`.

**Deleting an association disconnects the people that use it**, and deleting the last one disconnects everyone. To delete the subnet, destroy the association first. After you destroy a route or a rule, its addresses can't be reached through the VPN, unless another one allows it.

### Placement group

```ts [infra/compute.ts]
import { EC2PlacementGroup } from "@notation/aws/resources/ec2";

export const group = new EC2PlacementGroup("orders-group", {
  config: { GroupName: "orders", Strategy: "partition", PartitionCount: 3 },
});
```

`Strategy` is `"cluster"`, `"spread"`, `"partition"` or `"precision-time"`. `SpreadLevel` and `ParentGroupId` are optional. Don't set `LinkedGroupId` and `Operator`, which AWS reserves. Only the tags can change.

`GroupName` identifies the group, and deploy refuses a name that is taken. Stop using the group before you destroy it: terminate its instances, and delete the groups that have it as a parent.

### Instance event window

`EC2InstanceEventWindow` sets the hours in which AWS may run scheduled events, such as reboots. It takes `Name`, and either `TimeRanges` or `CronExpression`:

```ts [infra/compute.ts]
import { EC2InstanceEventWindow } from "@notation/aws/resources/ec2";

export const weekend = new EC2InstanceEventWindow("weekend", {
  config: { Name: "weekend-nights", CronExpression: "* 0-4,20-23 * * 0,6" },
});
```

Notation doesn't associate instances with the window. Do this in EC2, and undo it before you destroy the window. You can change the parameters, but not remove one.

### Capacity Manager data export

`EC2CapacityManagerDataExport` takes `S3BucketName`, `Schedule: "hourly"` and `OutputFormat`, which is `"csv"` or `"parquet"`, and optionally `S3BucketPrefix`. All of them are fixed. The policy of the bucket must let Capacity Manager write to it. Deleting the export keeps the files in the bucket, and you pay for their storage.

### IPAM

IPAM, the IP Address Manager, plans and tracks the addresses of your networks.

- **IPAM:** takes `Tier`, which is `"free"` or `"advanced"`, and optionally `OperatingRegions`, `Description`, `EnablePrivateGua` and `MeteredAccount`. **The `advanced` tier costs money for each address that is in use**, so `Tier` is required. An IPAM always covers its own region, and `OperatingRegions` adds others. Deploy removes regions that aren't in your code. An account can have one IPAM in each region.
- **Pool:** takes `IpamScopeId` and `AddressFamily`, which is `"ipv4"` or `"ipv6"`. `Locale`, `SourceIpamPoolId`, `SourceResource`, `PubliclyAdvertisable`, `AwsService` and `PublicIpSource` are optional. All of these are fixed. `Description`, `AutoImport`, `AllocationMinNetmaskLength`, `AllocationMaxNetmaskLength`, `AllocationDefaultNetmaskLength` and `AllocationResourceTags` can change. **A new pool is empty.** Notation doesn't add ranges to it, so provision them in IPAM.
- **Scope:** takes `IpamId`, `Description` and `ExternalAuthorityConfiguration`. The scope is private. Remove its pools before you destroy it. You can change the parameters, but not remove one.
- **Prefix list resolver:** takes `IpamId`, `AddressFamily`, which is `"ipv4"` or `"ipv6"` and fixed, `Description` and `Rules`. You can change `Description` and `Rules`, but not remove them. Deploy can't see a change of the rules that someone made outside your code.
- **External resource verification token:** takes `IpamId`, and has the output `TokenName`. Read the value of the token in AWS, because Notation doesn't put it into the state. A token expires, and deploy doesn't renew it. Declare another one with a new ID.

You can change the optional settings of an IPAM and a pool, but not remove them. The exceptions are `OperatingRegions`, `AllocationDefaultNetmaskLength` and `AllocationResourceTags`.

**Destroy doesn't delete what Notation doesn't know.** EC2 refuses to delete an IPAM that still has pools, and a pool that still has ranges, because deploy never sends `Cascade`. Release the allocations and remove the ranges of a pool in IPAM first. Destroying an IPAM deletes its history of addresses.

The outputs of an IPAM are `IpamId`, `IpamArn`, `PublicDefaultScopeId`, `PrivateDefaultScopeId`, `DefaultResourceDiscoveryId` and `DefaultResourceDiscoveryAssociationId`. Those of a pool are `IpamPoolId` and `IpamPoolArn`.

This resolver selects one fixed range and all VPCs of a scope:

```ts [infra/ipam.ts]
import {
  EC2Ipam,
  EC2IpamPrefixListResolver,
  EC2IpamScope,
} from "@notation/aws/resources/ec2";

const ipam = new EC2Ipam("networks", { config: { Tier: "advanced" } });
const IpamId = ipam.outputRef("IpamId");

const scope = new EC2IpamScope("shop-scope", {
  config: { IpamId, Description: "Networks of the shop" },
});

export const resolver = new EC2IpamPrefixListResolver("shop-ranges", {
  config: {
    IpamId,
    AddressFamily: "ipv4",
    Rules: [
      { RuleType: "static-cidr", StaticCidr: "10.20.0.0/16" },
      {
        RuleType: "ipam-resource-cidr",
        IpamScopeId: scope.outputRef("IpamScopeId"),
        ResourceType: "vpc",
      },
    ],
  },
});
```

### Verified Access trust provider

This lets Verified Access trust the users of IAM Identity Center:

```ts [infra/access.ts]
import { EC2VerifiedAccessTrustProvider } from "@notation/aws/resources/ec2";

export const users = new EC2VerifiedAccessTrustProvider("users", {
  config: {
    TrustProviderType: "user",
    UserTrustProviderType: "iam-identity-center",
    PolicyReferenceName: "staff",
  },
});
```

**Only IAM Identity Center works.** Notation leaves out `OidcOptions` and `NativeApplicationOidcOptions`, because they contain a client secret that would be in the state, and `DeviceOptions`. Create a provider for OpenID Connect or for devices outside Notation.

You can change `Description` and `SseSpecification`, but not remove them. The other parameters are fixed.

### Verified Access instance and group

Verified Access lets people open internal applications without a VPN. An instance has the trust providers, and a group has the policy that its applications share. This lets the staff with a verified email address use the applications of the shop:

```ts [infra/access.ts]
import {
  EC2VerifiedAccessGroup,
  EC2VerifiedAccessInstance,
} from "@notation/aws/resources/ec2";

const access = new EC2VerifiedAccessInstance("shop-access", {
  config: {
    AccessLogs: {
      CloudWatchLogs: { Enabled: true, LogGroup: "shop-access" },
    },
  },
});

export const applications = new EC2VerifiedAccessGroup("shop-applications", {
  config: {
    VerifiedAccessInstanceId: access.outputRef("VerifiedAccessInstanceId"),
    PolicyDocument: `permit(principal, action, resource)
when { context.staff.user.email.verified == true };`, // ← `staff` is the PolicyReferenceName
  },
});
```

**Attach the trust provider to the instance outside Notation**, before you deploy a policy that uses it, and detach it before you destroy the instance. Notation doesn't manage the endpoints of a group either, so remove them before you destroy the group.

`EC2VerifiedAccessInstance` takes these parameters:

| Parameter                      | Description                                                                                                                                                                    |
| :----------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AccessLogs`                   | `S3`, `CloudWatchLogs`, `KinesisDataFirehose`, `LogVersion` and `IncludeTrustContext`                                                                                          |
| `CidrEndpointsCustomSubDomain` | The domain for endpoints that lead to a range of addresses. Point it to the name servers in the output `Nameservers`. If you destroy the instance, these name servers are gone |
| `Description`                  | A text                                                                                                                                                                         |
| `FIPSEnabled`                  | Fixed. Whether the cryptography follows FIPS                                                                                                                                   |

If you set `AccessLogs`, deploy turns off each destination that it leaves out. If you leave it out, deploy doesn't look at the logs. `IncludeTrustContext: true` adds what the trust providers say about a person, such as their email address, to the logs.

`EC2VerifiedAccessGroup` takes these parameters, which can all change in place:

| Parameter                  | Description                                                 |
| :------------------------- | :---------------------------------------------------------- |
| `VerifiedAccessInstanceId` | Required                                                    |
| `PolicyDocument`           | The policy in the Cedar language. Deploy keeps it turned on |
| `SseSpecification`         | The KMS key that encrypts the data of the group             |
| `Description`              | A text                                                      |

If you leave out `PolicyDocument`, deploy doesn't look at the policy. **AWS doesn't document who can use the applications of a group without a policy, so set one.** The output is also `VerifiedAccessGroupArn`.

You can't remove `Description`, `CidrEndpointsCustomSubDomain`, `AccessLogs`, its `LogVersion`, `PolicyDocument` or `SseSpecification` from your code once it is set, because AWS doesn't document how to clear them. To stop the logs, set `Enabled: false` for each destination.

### Permissions of untested resources

For the classes that aren't in the second table, deploy needs the permissions of `ec2` to create, describe and delete each resource, such as `CreateVpnGateway`, `DescribeVpnGateways` and `DeleteVpnGateway`, and `CreateTags` and `DeleteTags` for tags. These are the exceptions and additions:

| Class                                        | Permissions                                                                                                                                                                                                                                                                                           |
| :------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EC2KeyPair`                                 | `ImportKeyPair` instead of `CreateKeyPair`                                                                                                                                                                                                                                                            |
| `EC2TransitGatewayPrefixListReference`       | `GetTransitGatewayPrefixListReferences` to read, and `ModifyTransitGatewayPrefixListReference`                                                                                                                                                                                                        |
| `EC2TransitGatewayPolicyTableEntry`          | `GetTransitGatewayPolicyTableEntries` to read, and `ModifyTransitGatewayPolicyTableEntry`                                                                                                                                                                                                             |
| `EC2InstanceConnectEndpoint`                 | `ModifyInstanceConnectEndpoint`                                                                                                                                                                                                                                                                       |
| `EC2RouteServer`                             | `ModifyRouteServer`                                                                                                                                                                                                                                                                                   |
| `EC2VpcBlockPublicAccessExclusion`           | `ModifyVpcBlockPublicAccessExclusion`                                                                                                                                                                                                                                                                 |
| `EC2FlowLog`                                 | `CreateFlowLogs`, `DescribeFlowLogs`, `DeleteFlowLogs`, and `iam:PassRole` for its roles                                                                                                                                                                                                              |
| `EC2VpcEndpointConnectionNotification`       | `ModifyVpcEndpointConnectionNotification`, and `DeleteVpcEndpointConnectionNotifications` to delete                                                                                                                                                                                                   |
| `EC2SecurityGroupVpcAssociation`             | `AssociateSecurityGroupVpc`, `DescribeSecurityGroupVpcAssociations`, `DisassociateSecurityGroupVpc`                                                                                                                                                                                                   |
| `EC2RouteServerAssociation`                  | `AssociateRouteServer`, `GetRouteServerAssociations`, `DisassociateRouteServer`                                                                                                                                                                                                                       |
| `EC2RouteServerPropagation`                  | `EnableRouteServerPropagation`, `GetRouteServerPropagations`, `DisableRouteServerPropagation`                                                                                                                                                                                                         |
| `EC2TransitGatewayRouteTablePropagation`     | `EnableTransitGatewayRouteTablePropagation`, `GetTransitGatewayRouteTablePropagations`, `DisableTransitGatewayRouteTablePropagation`                                                                                                                                                                  |
| `EC2TransitGatewayMulticastGroupMember`      | `RegisterTransitGatewayMulticastGroupMembers`, `SearchTransitGatewayMulticastGroups`, `DeregisterTransitGatewayMulticastGroupMembers`                                                                                                                                                                 |
| `EC2IpamPrefixListResolverTarget`            | `ModifyIpamPrefixListResolverTarget`                                                                                                                                                                                                                                                                  |
| `EC2SnapshotLock`                            | `LockSnapshot`, `DescribeLockedSnapshots`, `UnlockSnapshot`                                                                                                                                                                                                                                           |
| `EC2WindowsFastLaunch`                       | `EnableFastLaunch`, `DescribeFastLaunchImages`, `DisableFastLaunch`, and the permissions to launch the image                                                                                                                                                                                          |
| `EC2AwsNetworkPerformanceMetricSubscription` | `EnableAwsNetworkPerformanceMetricSubscription`, `DescribeAwsNetworkPerformanceMetricSubscriptions`, `DisableAwsNetworkPerformanceMetricSubscription`                                                                                                                                                 |
| `EC2TransitGateway`                          | `ModifyTransitGateway`                                                                                                                                                                                                                                                                                |
| `EC2DhcpOptionsAssociation`                  | `AssociateDhcpOptions`, `DescribeVpcs` and `DescribeDhcpOptions`                                                                                                                                                                                                                                      |
| `EC2TransitGatewayRouteTableAssociation`     | `AssociateTransitGatewayRouteTable`, `DescribeTransitGatewayAttachments` and `DisassociateTransitGatewayRouteTable`                                                                                                                                                                                   |
| `EC2Image`                                   | `DeregisterImage` instead of `DeleteImage`, and `ModifyImageAttribute`. For `DeprecationTime`, `EnableImageDeprecation` and `DisableImageDeprecation`. For `LaunchPermissions`, `DescribeImageAttribute`                                                                                              |
| `EC2ClientVpnEndpoint`                       | `ModifyClientVpnEndpoint`                                                                                                                                                                                                                                                                             |
| `EC2ClientVpnAuthorizationRule`              | `AuthorizeClientVpnIngress`, `DescribeClientVpnAuthorizationRules` and `RevokeClientVpnIngress`                                                                                                                                                                                                       |
| `EC2ClientVpnTargetNetwork`                  | `AssociateClientVpnTargetNetwork`, `DescribeClientVpnTargetNetworks` and `DisassociateClientVpnTargetNetwork`                                                                                                                                                                                         |
| `EC2InstanceEventWindow`                     | `ModifyInstanceEventWindow`                                                                                                                                                                                                                                                                           |
| `EC2IpamScope`                               | `ModifyIpamScope`                                                                                                                                                                                                                                                                                     |
| `EC2IpamPrefixListResolver`                  | `ModifyIpamPrefixListResolver`                                                                                                                                                                                                                                                                        |
| `EC2Ipam`                                    | `ModifyIpam`                                                                                                                                                                                                                                                                                          |
| `EC2IpamPool`                                | `ModifyIpamPool`                                                                                                                                                                                                                                                                                      |
| `EC2NetworkAclEntry`                         | `CreateNetworkAclEntry`, `DescribeNetworkAcls`, `ReplaceNetworkAclEntry`, `DeleteNetworkAclEntry`                                                                                                                                                                                                     |
| `EC2VpcCidrBlockAssociation`                 | `AssociateVpcCidrBlock`, `DescribeVpcs`, `DisassociateVpcCidrBlock`                                                                                                                                                                                                                                   |
| `EC2NetworkInterface`                        | `ModifyNetworkInterfaceAttribute`, `AssignPrivateIpAddresses`, `UnassignPrivateIpAddresses`, `AssignIpv6Addresses`, `UnassignIpv6Addresses`                                                                                                                                                           |
| `EC2VolumeAttachment`                        | `AttachVolume`, `DescribeVolumes`, `DetachVolume`                                                                                                                                                                                                                                                     |
| `EC2ManagedPrefixList`                       | `GetManagedPrefixListEntries`, `ModifyManagedPrefixList`                                                                                                                                                                                                                                              |
| `EC2VpcEndpointService`                      | `CreateVpcEndpointServiceConfiguration`, `DescribeVpcEndpointServiceConfigurations`, `DescribeVpcEndpointServicePermissions`, `ModifyVpcEndpointServiceConfiguration`, `ModifyVpcEndpointServicePermissions`, `ModifyVpcEndpointServicePayerResponsibility`, `DeleteVpcEndpointServiceConfigurations` |
| `EC2VpnConnection`                           | `ModifyVpnConnection`, `ModifyVpnConnectionOptions`                                                                                                                                                                                                                                                   |
| `EC2TransitGatewayRoute`                     | `SearchTransitGatewayRoutes` to read, and `ReplaceTransitGatewayRoute`                                                                                                                                                                                                                                |
| `EC2TransitGatewayVpcAttachment`             | `ModifyTransitGatewayVpcAttachment`                                                                                                                                                                                                                                                                   |
| `EC2NetworkInsightsAnalysis`                 | `StartNetworkInsightsAnalysis` instead of `Create`, and `DescribeNetworkInsightsAnalyses`                                                                                                                                                                                                             |
| `EC2NetworkInsightsAccessScopeAnalysis`      | `StartNetworkInsightsAccessScopeAnalysis` instead of `Create`, and `DescribeNetworkInsightsAccessScopeAnalyses`                                                                                                                                                                                       |
| `EC2VerifiedAccessTrustProvider`             | `ModifyVerifiedAccessTrustProvider`                                                                                                                                                                                                                                                                   |
| `EC2VerifiedAccessInstance`                  | `ModifyVerifiedAccessInstance`. For `AccessLogs`, `DescribeVerifiedAccessInstanceLoggingConfigurations` and `ModifyVerifiedAccessInstanceLoggingConfiguration`                                                                                                                                        |
| `EC2VerifiedAccessGroup`                     | `ModifyVerifiedAccessGroup`, `GetVerifiedAccessGroupPolicy` and `ModifyVerifiedAccessGroupPolicy`                                                                                                                                                                                                     |

These classes need exactly the permissions in this table, and `CreateTags` and `DeleteTags` for tags:

| Class                                                       | Permissions                                                                                                                                                                                       |
| :---------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EC2TrafficMirrorTarget`                                    | `CreateTrafficMirrorTarget`, `DescribeTrafficMirrorTargets`, `DeleteTrafficMirrorTarget`                                                                                                          |
| `EC2TrafficMirrorFilterRule`                                | `CreateTrafficMirrorFilterRule`, `DescribeTrafficMirrorFilterRules`, `ModifyTrafficMirrorFilterRule`, `DeleteTrafficMirrorFilterRule`                                                             |
| `EC2TrafficMirrorSession`                                   | `CreateTrafficMirrorSession`, `DescribeTrafficMirrorSessions`, `ModifyTrafficMirrorSession`, `DeleteTrafficMirrorSession`                                                                         |
| `EC2NetworkInterfacePermission`                             | `CreateNetworkInterfacePermission`, `DescribeNetworkInterfacePermissions`, `DeleteNetworkInterfacePermission`                                                                                     |
| `EC2CapacityReservationFleet`                               | `CreateCapacityReservationFleet`, `DescribeCapacityReservationFleets`, `ModifyCapacityReservationFleet`, `CancelCapacityReservationFleets`                                                        |
| `EC2MetricCategory`                                         | `CreateMetricCategory`, `DescribeMetricCategories`, `ModifyMetricCategory`, `DeleteMetricCategory`                                                                                                |
| `EC2SecondaryNetwork`                                       | `CreateSecondaryNetwork`, `DescribeSecondaryNetworks`, `DeleteSecondaryNetwork`                                                                                                                   |
| `EC2SecondarySubnet`                                        | `CreateSecondarySubnet`, `DescribeSecondarySubnets`, `DeleteSecondarySubnet`                                                                                                                      |
| `EC2VirtualEdgeNetworkGateway`                              | `CreateVirtualEdgeNetworkGateway`, `DescribeVirtualEdgeNetworkGateways`, `DeleteVirtualEdgeNetworkGateway`                                                                                        |
| `EC2VirtualEdgeNetworkGatewayRouteTable`                    | `CreateVirtualEdgeNetworkGatewayRouteTable`, `DescribeVirtualEdgeNetworkGatewayRouteTables`, `DeleteVirtualEdgeNetworkGatewayRouteTable`                                                          |
| `EC2VirtualEdgeNetworkGatewayRouteTableAssociation`         | `CreateVirtualEdgeNetworkGatewayRouteTableAssociation`, `DescribeVirtualEdgeNetworkGatewayRouteTableAssociations`, `DeleteVirtualEdgeNetworkGatewayRouteTableAssociation`                         |
| `EC2LocalGatewayRouteTable`                                 | `CreateLocalGatewayRouteTable`, `DescribeLocalGatewayRouteTables`, `DeleteLocalGatewayRouteTable`                                                                                                 |
| `EC2LocalGatewayRouteTableVpcAssociation`                   | `CreateLocalGatewayRouteTableVpcAssociation`, `DescribeLocalGatewayRouteTableVpcAssociations`, `DeleteLocalGatewayRouteTableVpcAssociation`                                                       |
| `EC2LocalGatewayVirtualInterfaceGroup`                      | `CreateLocalGatewayVirtualInterfaceGroup`, `DescribeLocalGatewayVirtualInterfaceGroups`, `DeleteLocalGatewayVirtualInterfaceGroup`                                                                |
| `EC2LocalGatewayVirtualInterface`                           | `CreateLocalGatewayVirtualInterface`, `DescribeLocalGatewayVirtualInterfaces`, `DeleteLocalGatewayVirtualInterface`                                                                               |
| `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation` | `CreateLocalGatewayRouteTableVirtualInterfaceGroupAssociation`, `DescribeLocalGatewayRouteTableVirtualInterfaceGroupAssociations`, `DeleteLocalGatewayRouteTableVirtualInterfaceGroupAssociation` |

AWS's list of permissions doesn't have those of `EC2MetricCategory` and the three virtual edge classes yet. They probably have the names of the calls, as shown here.
