---
"@notation/aws": minor
---

Add 10 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

- Systems Manager: `SystemsManagerDocument` and `SystemsManagerAssociation` from `@notation/aws/resources/ssm`
- KMS: `KMSGrant` from `@notation/aws/resources/kms`
- Kinesis: `KinesisStreamConsumer` and `KinesisResourcePolicy` from `@notation/aws/resources/kinesis`
- CloudWatch: `CloudWatchAnomalyDetector` and `CloudWatchMetricStream` from `@notation/aws/resources/cloudwatch`
- CloudWatch Logs: `CloudWatchLogsQueryDefinition`, `CloudWatchLogsResourcePolicy` and `CloudWatchLogsLogAnomalyDetector` in `cloudwatchLogs` from `@notation/aws/resources`

State doesn't store what can hold a secret. A `SystemsManagerDocument` takes its text from a file, and state has only the path and a hash. A `SystemsManagerAssociation` has no `Parameters` or `TargetMaps`, and a `KMSGrant` doesn't keep the grant token.
