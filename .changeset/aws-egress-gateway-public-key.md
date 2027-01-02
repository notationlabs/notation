---
"@notation/aws": minor
---

Add two resources to the optional AWS services:

- `EC2EgressOnlyInternetGateway`, from `@notation/aws/resources/ec2`, lets IPv6 traffic out of a VPC but not in.
- `CloudFrontPublicKey`, from `@notation/aws/resources/cloudfront`, is a public key that CloudFront uses to check signed URLs and cookies. Use its `Id` in a `CloudFrontKeyGroup`.

Neither has a Blood version.
