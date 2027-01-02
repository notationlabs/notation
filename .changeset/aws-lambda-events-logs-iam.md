---
"@notation/aws": minor
---

Add nine AWS resources. They are untested, so deploy refuses to replace them.

- From `@notation/aws/resources`: `lambda.LambdaAlias`, `lambda.LambdaFunctionUrl`, `lambda.LambdaCodeSigningConfig`, `lambda.LambdaCapacityProvider`, `eventBridge.EventBridgeArchive`, `eventBridge.EventBridgeEndpoint`, `cloudwatchLogs.CloudWatchLogsLogStream` and `iam.IAMWorkloadIdentityProvider`
- From `@notation/aws/resources/cloudwatch`, with the package `@notation/blueprints-aws-cloudwatch`: `CloudWatchResourceMetricsConfiguration`

None of them has a Blood version.
