---
"@notation/aws": minor
---

Add 9 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

- ECR: `ECRPullThroughCacheRule` and `ECRRepositoryCreationTemplate` from `@notation/aws/resources/ecr`
- DynamoDB: `DynamoDBResourcePolicy`, `DynamoDBKinesisStreamingDestination`, `DynamoDBContributorInsights` and `DynamoDBGlobalTable` in `dynamodb` from `@notation/aws/resources`
- CloudWatch Logs: `CloudWatchLogsDelivery`, `CloudWatchLogsDeliveryDestinationPolicy` and `CloudWatchLogsDestination` in `cloudwatchLogs` from `@notation/aws/resources`

`DynamoDBGlobalTable` manages global tables of the legacy version 2017.11.29. It adds replicas but never removes one. You can drop a region from your code after you remove its replica yourself. It can't delete a global table that still has replicas.
