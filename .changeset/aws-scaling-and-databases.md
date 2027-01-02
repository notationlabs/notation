---
"@notation/aws": minor
---

Add 21 AWS resources.

Five more settings of an S3 bucket, in `s3` of `@notation/aws/resources`: `BucketReplicationConfiguration`, `BucketIntelligentTieringConfiguration`, `BucketInventoryConfiguration`, `BucketAnalyticsConfiguration` and `BucketMetricsConfiguration`.

Resources of optional services. Install the package of a service, such as `@notation/blueprints-aws-dsql`, and import its classes from `@notation/aws/resources/<service>`:

- `auto-scaling`: `AutoScalingScalingPolicy`, `AutoScalingScheduledAction`, `AutoScalingLifecycleHook` and `AutoScalingNotificationConfiguration`
- `application-auto-scaling`: `ApplicationAutoScalingScalableTarget` and `ApplicationAutoScalingScheduledAction`
- `docdb`: `DocDBCluster` and `DocDBEventSubscription`
- `dsql`: `DSQLCluster` and `DSQLStream`
- `memorydb`: `MemoryDBACL`
- `neptune`: `NeptuneEventSubscription`
- `opensearch`: `OpenSearchInboundConnection`
- `opensearchserverless`: `OpenSearchServerlessVpcEndpoint`
- `sagemaker`: `SageMakerAssociation` and `SageMakerInferenceGateway`

They are all untested, so deploy refuses to replace them. None of them has a Blood version.
