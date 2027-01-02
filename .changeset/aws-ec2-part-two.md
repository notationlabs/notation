---
"@notation/aws": minor
---

Add 16 more EC2 resources. Import them from `@notation/aws/resources/ec2`:

- Traffic mirroring: `EC2TrafficMirrorTarget`, `EC2TrafficMirrorFilterRule` and `EC2TrafficMirrorSession`
- Access and capacity: `EC2NetworkInterfacePermission`, `EC2CapacityReservationFleet` and `EC2MetricCategory`
- Secondary networks: `EC2SecondaryNetwork`, `EC2SecondarySubnet`, `EC2VirtualEdgeNetworkGateway`, `EC2VirtualEdgeNetworkGatewayRouteTable` and `EC2VirtualEdgeNetworkGatewayRouteTableAssociation`
- Outposts: `EC2LocalGatewayRouteTable`, `EC2LocalGatewayRouteTableVpcAssociation`, `EC2LocalGatewayVirtualInterfaceGroup`, `EC2LocalGatewayVirtualInterface` and `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation`

All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
