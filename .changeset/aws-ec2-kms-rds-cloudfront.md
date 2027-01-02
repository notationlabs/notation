---
"@notation/aws": minor
---

Add 14 **Untested** AWS resources. They follow AWS's documentation, and deploy never replaces them:

- EC2: `EC2NatGateway`, `EC2SecurityGroupVpcAssociation`, `EC2RouteServerAssociation`, `EC2RouteServerPropagation`, `EC2TransitGatewayRouteTablePropagation`, `EC2TransitGatewayMulticastGroupMember`, `EC2IpamPrefixListResolverTarget`, `EC2SnapshotLock`, `EC2WindowsFastLaunch` and `EC2AwsNetworkPerformanceMetricSubscription`
- KMS: `KMSKey`
- RDS: `RDSEventSubscription`
- CloudFront: `CloudFrontFieldLevelEncryptionProfile` and `CloudFrontResourcePolicy`

Destroying a `KMSKey` makes everything encrypted with it unreadable after 30 days. None of the resources has a Blood version.
