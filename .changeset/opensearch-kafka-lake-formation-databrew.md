---
"@notation/aws": minor
---

Add Untested resources for more optional AWS services. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-databrew`, and import the classes from its path, such as `@notation/aws/resources/databrew`:

- `opensearchserverless`: `OpenSearchServerlessCollection`, `OpenSearchServerlessCollectionGroup`, `OpenSearchServerlessIndex`, `OpenSearchServerlessIngestionStream` and `OpenSearchServerlessSecurityConfig`
- `kafka`: `KafkaVpcConnection` and `KafkaAssessment`
- `kafkaconnect`: `KafkaConnectCustomPlugin` and `KafkaConnectWorkerConfiguration`
- `lakeformation`: `LakeFormationRegisteredLocation`, `LakeFormationLFTagExpression`, `LakeFormationRLSPolicy` and `LakeFormationIdentityCenterConfiguration`
- `databrew`: `DataBrewDataset`, `DataBrewProject`, `DataBrewRuleset` and `DataBrewSchedule`
- `osis`: `OSISPipelineEndpoint`
- `kinesis-analytics-v2`: `KinesisAnalyticsV2Snapshot` and `KinesisAnalyticsV2ApplicationSnapshot`

They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
