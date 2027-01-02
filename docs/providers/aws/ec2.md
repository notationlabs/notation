# Amazon EC2

Amazon EC2 runs virtual servers, which it calls instances, in a VPC, a private network in an AWS region. Notation manages the network, the instances, and what an instance uses, such as a volume.

These classes manage a VPC and the parts that connect and protect it:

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

These classes manage instances. To keep several instances running, use an [Auto Scaling group](./auto-scaling.md#auto-scaling-group).

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EC2LaunchTemplate`](#launch-template) | The settings for new instances, in versions | Tested |
| [`EC2Instance`](#instance) | One virtual server | **Untested** |
| [`EC2Volume`](#volume) | A disk that outlives the instance that uses it | **Untested** |
| [`EC2ElasticIp`](#elastic-ip) | A public IPv4 address that stays the same | **Untested** |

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
| [`EC2DhcpOptions`](#dhcp-options-and-network-acl) | The DNS servers and domain name that instances get | **Untested** |
| [`EC2NetworkAcl`](#dhcp-options-and-network-acl) | A firewall for whole subnets | **Untested** |
| [`EC2InstanceConnectEndpoint`](#instance-connect-endpoint) | Access to instances without a public address | **Untested** |
| [`EC2VpcBlockPublicAccessExclusion`](#public-access-exclusion) | A subnet that can use the internet although the region blocks it | **Untested** |
| [`EC2VpcEndpointConnectionNotification`](#endpoint-connection-notification) | Messages to an SNS topic about the connections of an endpoint | **Untested** |
| [`EC2VpcPeeringConnection`](#vpc-peering-connection) | A private connection between two VPCs | **Untested** |
| [`EC2CarrierGateway`](#gateways) | The gateway of a VPC in a Wavelength Zone | **Untested** |
| [`EC2VpnGateway`](#gateways) | The AWS side of a VPN connection | **Untested** |
| [`EC2VpnConcentrator`](#gateways) | A transit gateway attachment for the VPNs of many sites | **Untested** |
| [`EC2RouteServer`](#route-server) | A server that learns routes over BGP | **Untested** |
| [`EC2RouteServerEndpoint`](#route-server) | The address of a route server in a subnet | **Untested** |
| [`EC2RouteServerPeer`](#route-server) | A BGP session between an endpoint and an appliance | **Untested** |
| [`EC2SecondaryNetworkAcl`](#secondary-network) | A firewall for secondary subnets | **Untested** |
| [`EC2SecondaryNetworkAclAssociation`](#secondary-network) | Which network ACL a secondary subnet uses | **Untested** |
| [`EC2VirtualEdgeNetworkRouteServerPeer`](#secondary-network) | A BGP session in a secondary subnet | **Untested** |
| [`EC2TransitGatewayRouteTable`](#transit-gateway-routing) | A route table of a transit gateway | **Untested** |
| [`EC2TransitGatewayPrefixListReference`](#transit-gateway-routing) | A route for all ranges in a prefix list | **Untested** |
| [`EC2TransitGatewayRouteTableAnnouncement`](#transit-gateway-routing) | The announcement of a route table to a peer | **Untested** |
| [`EC2TransitGatewayPolicyTable`](#transit-gateway-routing) | A set of rules that choose a route table | **Untested** |
| [`EC2TransitGatewayPolicyTableEntry`](#transit-gateway-routing) | A rule in a policy table | **Untested** |
| [`EC2TransitGatewayPeeringAttachment`](#transit-gateway-attachments) | A connection to another transit gateway | **Untested** |
| [`EC2TransitGatewayConnect`](#transit-gateway-attachments) | An attachment for appliances that use GRE | **Untested** |
| [`EC2TransitGatewayConnectPeer`](#transit-gateway-attachments) | A GRE tunnel to an appliance | **Untested** |
| [`EC2TransitGatewayMulticastDomain`](#transit-gateway-attachments) | A multicast network on a transit gateway | **Untested** |
| [`EC2TransitGatewayMeteringPolicy`](#transit-gateway-attachments) | How the use of a transit gateway is metered | **Untested** |
| [`EC2KeyPair`](#key-pair) | A public key for access to new instances | **Untested** |
| [`EC2Snapshot`](#snapshot) | A backup of an EBS volume | **Untested** |
| [`EC2ImageUsageReport`](#image-usage-report) | A report of how a machine image is used | **Untested** |
| [`EC2PublicIpv4Pool`](#public-ipv4-pool) | A pool for your own public IPv4 addresses | **Untested** |
| [`EC2NetworkInsightsPath`](#network-analysis) | A path for Reachability Analyzer to test | **Untested** |
| [`EC2NetworkInsightsAccessScope`](#network-analysis) | The traffic for Network Access Analyzer to look for | **Untested** |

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

| Parameter | Description |
| :--- | :--- |
| `LaunchTemplateName` | Required. 3 to 128 characters. Deploy refuses to change it |
| `LaunchTemplateData` | Required. The settings of the instances, with the names of the EC2 API |
| `UserData` | See [User data](#user-data) |
| `VersionDescription` | Up to 255 characters |
| `Tags` | The tags of the template. For the tags of the instances, use `LaunchTemplateData.TagSpecifications` |

Deploy never takes over a template that has the name. EC2 accepts some settings that can't start an instance, and only warns about them. Deploy then deletes what it just made and fails, so the default version stays as it was.

If someone makes another version the default one, or changes its settings, the next deploy makes your config the default again. Deploy can't see a member that EC2 adds to one of the settings in your config, such as another `MetadataOptions` member.

`LaunchTemplateData` refuses these members: security group names, kernel and RAM disk IDs, Elastic GPUs, Elastic Inference, a Spot request with an end date, and `UserData`, which is a parameter of its own.

### User data

`UserData` is a script or a [cloud-init](https://cloud-init.io) config that an instance runs when it starts for the first time. Write it as plain text of up to 16 KB, and deploy encodes it.

**State stores user data that you write in your code as plain text.** Plans and logs hide it. If it has a secret, pass the whole text from a [credential source](../../core/secrets.md#external-sources), which keeps it out of the state. It is still readable on the instance, and for everyone who can read the template or the instance's attributes in EC2. A better way is to give the instance an IAM role, and let the script read the secret from Secrets Manager.

Deploy repairs user data that someone changed outside your code, unless it comes from a credential source. Then deploy can't see the change.

### Instance

> **`EC2Instance`, `EC2Volume` and `EC2ElasticIp` are Untested.** They only follow AWS's documentation, because an instance, a volume and a public address cost money, so no test of Notation creates them. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`.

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

| Change | What deploy does |
| :--- | :--- |
| `SecurityGroupIds`, `SourceDestCheck`, `DisableApiTermination`, `DisableApiStop`, `InstanceInitiatedShutdownBehavior`, `MetadataOptions`, `Monitoring`, `CreditSpecification`, `MaintenanceOptions`, `Tags` | Changes the running instance |
| `InstanceType`, `UserData`, `EbsOptimized` | Fails until you stop the instance. Deploy again, and then start it. Changed user data doesn't run again by itself |
| `LaunchTemplate`, `ImageId`, `KeyName`, `SubnetId`, `PrivateIpAddress`, `Ipv6AddressCount`, `NetworkInterfaces`, `IamInstanceProfile`, `BlockDeviceMappings`, `Placement`, `CpuOptions`, `CapacityReservationSpecification`, `HibernationOptions`, `LicenseSpecifications`, `EnclaveOptions`, `PrivateDnsNameOptions`, `InstanceMarketOptions`, `NetworkPerformanceOptions` | Refuses the change, because only a new instance can have it. Declare an instance with another ID |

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

| Parameter | Description |
| :--- | :--- |
| `AvailabilityZone`, `AvailabilityZoneId` | Fixed. Set exactly one |
| `Size` | In GiB. Required without a snapshot |
| `VolumeType`, `Iops`, `Throughput` | The kind of disk and its speed |
| `Encrypted`, `KmsKeyId` | Fixed |
| `SnapshotId`, `VolumeInitializationRate` | Fixed. The snapshot to copy, and how fast |
| `OutpostArn` | Fixed |
| `MultiAttachEnabled` | Whether several instances can attach it. Default `false` |
| `TrimOnAttach` | `"enabled"` or `"disabled"` |
| `AutoEnableIO` | Whether I/O goes on when EC2 finds that the data may be inconsistent. Default `false` |

**A volume can only grow.** Deploy refuses a smaller `Size`, also if someone made the volume larger outside your code. After it has grown, extend the file system on the instance yourself. EC2 then optimizes the volume for up to some hours, and deploy refuses another change until that is done. EC2 allows 4 changes in 24 hours.

Deploy ignores `Size`, `VolumeType`, `Iops`, `Throughput` and `TrimOnAttach` when you leave them out, also when you remove them from your code. Notation doesn't attach the volume to an instance, copy another volume, or manage a volume in several zones. The output is `VolumeId`.

### Elastic IP

```ts [infra/address.ts]
import { EC2ElasticIp } from "@notation/aws/resources/ec2";

export const address = new EC2ElasticIp("shop-address", {
  config: { Tags: { Name: "shop" } },
});
```

AWS charges for the address while you have it. The outputs are `AllocationId`, `PublicIp`, and `CarrierIp` or `CustomerOwnedIp` for those kinds of address.

**If you destroy the address or remove it from your code, AWS can give it to someone else.** So deploy refuses the delete while the address is associated with an instance or a network interface. Disassociate it first.

Only `Tags` can change. `PublicIpv4Pool`, `NetworkBorderGroup`, `CustomerOwnedIpv4Pool` and `IpamPoolId` are fixed, and choose where the address comes from. Notation doesn't associate the address, set its reverse DNS name, or recover an address that you released.

If the reply to a create gets lost, the next deploy can't find the address. Look for it in EC2 before you deploy again. For a launch template, an instance and a volume, deploy repeats the same request, which can't make a second one.

### Permissions of instances

Deploy needs these permissions of `ec2`, and `CreateTags` and `DeleteTags` for tags:

| Class | Permissions |
| :--- | :--- |
| `EC2LaunchTemplate` | `CreateLaunchTemplate`, `CreateLaunchTemplateVersion`, `ModifyLaunchTemplate`, `DescribeLaunchTemplates`, `DescribeLaunchTemplateVersions`, `DeleteLaunchTemplate`, `DeleteLaunchTemplateVersions` |
| `EC2Instance` | `RunInstances`, `DescribeInstances`, `DescribeInstanceAttribute`, `ModifyInstanceAttribute`, `TerminateInstances`. For the settings of the same names, `ModifyInstanceMetadataOptions`, `ModifyInstanceMaintenanceOptions`, `MonitorInstances`, `UnmonitorInstances`, `DescribeInstanceCreditSpecifications` and `ModifyInstanceCreditSpecification` |
| `EC2Volume` | `CreateVolume`, `DescribeVolumes`, `DescribeVolumesModifications`, `ModifyVolume`, `DeleteVolume`. For `AutoEnableIO`, `DescribeVolumeAttribute` and `ModifyVolumeAttribute` |
| `EC2ElasticIp` | `AllocateAddress`, `DescribeAddresses`, `ReleaseAddress` |

An instance profile also needs `iam:PassRole` for its role. An image from Parameter Store also needs `ssm:GetParameters`.

## Untested resources

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them, and update the parameters that aren't fixed.

A **fixed** parameter can't change after the resource is created. Deploy can't see a change that someone made to it outside your code.

AWS assigns the ID of most of these resources. If a deploy is interrupted during a create, the next deploy can't find the resource and may create another, so look for the first one in EC2. `EC2TransitGatewayPrefixListReference` and `EC2TransitGatewayPolicyTableEntry` are exceptions, because your code sets what identifies them.

Every class takes `Tags`, which you can change in place, except `EC2NetworkInterfacePermission`, `EC2VpcEndpointConnectionNotification`, `EC2TransitGatewayPrefixListReference` and `EC2TransitGatewayPolicyTableEntry`. The output is the ID of the resource, such as `TrafficMirrorTargetId`.

Deploy waits until AWS has created, changed or deleted the resource, if AWS reports its state and the section of the class doesn't say otherwise.

**Some of these resources cost money while they exist**, such as transit gateway attachments, route server endpoints and VPN concentrators. Check the prices of AWS first.

Notation doesn't manage transit gateways, managed prefix lists or VPC endpoints. Create them outside Notation and use their IDs in your code.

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
  },
});
```

**Deploy only sends the request.** The owner of the other VPC has to accept it within 7 days, also if both VPCs are in your account. Deploy doesn't wait for this, and doesn't report why a request failed, was rejected or has expired. Check the status in AWS, and then add routes on both sides.

A connection that AWS lists as `deleted` counts as missing, and so does a request that failed, was rejected or has expired. **The next deploy then sends a new request**, also if the other owner has rejected the last one. Destroy waits until the connection is gone.

Set `PeerOwnerId` and `PeerRegion` for a VPC in another account or region. Notation doesn't manage the options of either side, such as DNS resolution between the VPCs or multipath resilience, because AWS accepts them only once the connection is active.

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

These classes belong to a secondary network too:

- `EC2SecondaryNetworkAcl` takes `SecondaryNetworkId`, and optionally `AddressType`. Notation doesn't manage its rules.
- `EC2SecondaryNetworkAclAssociation` takes `SecondaryNetworkAclId` and `SecondarySubnetId`.
- `EC2VirtualEdgeNetworkRouteServerPeer` takes `SecondarySubnetId`, `AmazonSideAsn` and `BgpOptions`, and optionally `Ipv4PeerAddressRange`, `Ipv6PeerAddressRange` and `RouteServerEndpoint`.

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

For the classes that aren't in the second table, deploy needs the permissions of `ec2` to create, describe and delete each resource, such as `CreateVpnGateway`, `DescribeVpnGateways` and `DeleteVpnGateway`, and `CreateTags` and `DeleteTags` for tags. These are the exceptions and additions:

| Class | Permissions |
| :--- | :--- |
| `EC2KeyPair` | `ImportKeyPair` instead of `CreateKeyPair` |
| `EC2TransitGatewayPrefixListReference` | `GetTransitGatewayPrefixListReferences` to read, and `ModifyTransitGatewayPrefixListReference` |
| `EC2TransitGatewayPolicyTableEntry` | `GetTransitGatewayPolicyTableEntries` to read, and `ModifyTransitGatewayPolicyTableEntry` |
| `EC2InstanceConnectEndpoint` | `ModifyInstanceConnectEndpoint` |
| `EC2RouteServer` | `ModifyRouteServer` |
| `EC2VpcBlockPublicAccessExclusion` | `ModifyVpcBlockPublicAccessExclusion` |
| `EC2VpcEndpointConnectionNotification` | `ModifyVpcEndpointConnectionNotification`, and `DeleteVpcEndpointConnectionNotifications` to delete |

These classes need exactly the permissions in this table, and `CreateTags` and `DeleteTags` for tags:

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
