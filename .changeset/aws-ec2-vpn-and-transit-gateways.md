---
"@notation/aws": minor
---

Add 12 **Untested** EC2 resources to `@notation/aws/resources/ec2`. They follow AWS's documentation, and deploy never replaces them:

- Instances and storage: `EC2VolumeAttachment` and `EC2NetworkInterface`
- Inside a VPC: `EC2NetworkAclEntry`, `EC2VpcCidrBlockAssociation`, `EC2ManagedPrefixList` and `EC2VpcEndpointService`
- VPN: `EC2CustomerGateway` and `EC2VpnConnection`
- Transit gateways: `EC2TransitGatewayVpcAttachment` and `EC2TransitGatewayRoute`
- IP addresses: `EC2Ipam` and `EC2IpamPool`

Notation never takes, shows or stores the pre-shared keys of a VPN connection. Deploy never forces a volume off an instance, and never deletes the pools of an IPAM with it. None of the resources has a Blood version.
