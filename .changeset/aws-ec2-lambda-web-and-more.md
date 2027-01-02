---
"@notation/aws": minor
---

Add 24 AWS resources. All are Untested, and none has a Blood version.

- EC2: `EC2CapacityManagerDataExport`, `EC2ClientVpnTargetNetwork`, `EC2InstanceEventWindow`, `EC2IpamExternalResourceVerificationToken`, `EC2IpamPrefixListResolver`, `EC2IpamScope`, `EC2NetworkInsightsAccessScopeAnalysis`, `EC2NetworkInsightsAnalysis`, `EC2PlacementGroup`, `EC2TransitGateway` and `EC2VerifiedAccessTrustProvider`
- Lambda Web Functions: `LambdaWebFunction`, `LambdaWebFunctionEndpoint` and `LambdaWebFunctionRevision`
- CloudFront: `CloudFrontConnectionGroup`, `CloudFrontResponseHeadersPolicy`, `CloudFrontTrustStore` and `CloudFrontVpcOrigin`
- CloudWatch: `CloudWatchAlarmMuteRule`
- CloudWatch Logs: `CloudWatchLogsDeliveryDestination`, `CloudWatchLogsDeliverySource` and `CloudWatchLogsScheduledQuery`
- ECR: `ECRPullTimeUpdateExclusion`
- IAM: `IAMServerCertificate`

CloudWatch Logs and IAM are included. The other services are optional. Install the package of the service, such as `@notation/blueprints-aws-lambda-web`, and import the classes from its path, such as `@notation/aws/resources/lambda-web`.
