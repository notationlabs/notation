---
"@notation/aws": minor
---

Add 31 **Untested** EC2 resources to `@notation/aws/resources/ec2`. They follow AWS's documentation, and deploy never replaces them:

- Inside a VPC: `EC2DhcpOptions`, `EC2NetworkAcl`, `EC2InstanceConnectEndpoint`, `EC2VpcBlockPublicAccessExclusion`, `EC2VpcEndpointConnectionNotification`, `EC2VpcPeeringConnection` and `EC2CarrierGateway`
- VPN: `EC2VpnGateway` and `EC2VpnConcentrator`
- Route servers: `EC2RouteServer`, `EC2RouteServerEndpoint` and `EC2RouteServerPeer`
- Secondary networks: `EC2SecondaryNetworkAcl`, `EC2SecondaryNetworkAclAssociation` and `EC2VirtualEdgeNetworkRouteServerPeer`
- Transit gateways: `EC2TransitGatewayRouteTable`, `EC2TransitGatewayPrefixListReference`, `EC2TransitGatewayRouteTableAnnouncement`, `EC2TransitGatewayPolicyTable`, `EC2TransitGatewayPolicyTableEntry`, `EC2TransitGatewayPeeringAttachment`, `EC2TransitGatewayConnect`, `EC2TransitGatewayConnectPeer`, `EC2TransitGatewayMulticastDomain` and `EC2TransitGatewayMeteringPolicy`
- Instances and storage: `EC2KeyPair`, `EC2Snapshot`, `EC2ImageUsageReport` and `EC2PublicIpv4Pool`
- Network analysis: `EC2NetworkInsightsPath` and `EC2NetworkInsightsAccessScope`

Destroying an `EC2Snapshot` deletes the backup. None of the resources has a Blood version.
