---
"@notation/aws": minor
---

Deploy now asks you to approve the delete or replacement of these resources, because other resources depend on them: `EC2Vpc`, `EC2Subnet`, `EC2SecurityGroup`, `EC2RouteTable`, `EC2InternetGateway`, `EC2NatGateway`, `ECSCluster`, `EFSAccessPoint`, `RDSDBProxy`, `RDSDBClusterEndpoint`, `IAMRole`, `IAMInstanceProfile`, `WAFV2WebACL` and `CognitoResourceServer`.

A replacement of `ECSCluster`, `EFSAccessPoint` or `IAMRole` also needs `--override-loss-protection`.

Deploy refuses to replace an `EC2Vpc` or `EC2Subnet` only because an IPv6 input changed, such as `AmazonProvidedIpv6CidrBlock`. To replace it anyway, pass `--replace` with its ID.
