---
"@notation/aws": minor
---

Add 27 AWS resources. All are **Untested**, and none has a Blood version.

- Athena: `AthenaNamedQuery`
- Budgets: `BudgetsBudget`
- CloudHSM: `CloudHSMV2Cluster`
- CloudTrail: `CloudTrailDashboard`
- CodeArtifact: `CodeArtifactDomain`
- CodeCommit: `CodeCommitApprovalRuleTemplateAssociation`
- CodePipeline: `CodePipelineWebhook`
- Cost Explorer: `CostExplorerCostCategory`
- DevOps Guru: `DevOpsGuruNotificationChannel`
- DocumentDB: `DocDBElasticCluster`
- Elastic VMware Service: `EVSEnvironment`
- HealthLake: `HealthLakeFhirDatastore`
- IAM Roles Anywhere: `RolesAnywhereCrl`
- Inspector: `Inspector2CodeSecurityScanConfiguration`
- Kinesis Video Streams: `KinesisVideoSignalingChannel`
- MemoryDB: `MemoryDBUser`
- MWAA Serverless: `MWAAServerlessWorkflow`
- Neptune Analytics: `NeptuneAnalyticsGraphSnapshot`
- Network Manager: `NetworkManagerNetworkScope`
- OpenSearch memory: `AmazonOpenSearchMemorySpace`
- Parallel Computing Service: `PCSQueue`
- Payment Cryptography: `PaymentCryptographyAlias`
- QuickSight: `QuickSightRoleMembership`
- Rekognition: `RekognitionProject`
- Resource Groups: `ResourceGroupsTagSyncTask`
- S3 Files: `S3FilesMountTarget`
- User Notifications contacts: `NotificationsContactsEmailContact`

Some settings can hold a secret that Notation would store as plain text, so these resources leave them out: the passwords of a MemoryDB user, the token of a CodePipeline webhook, the licence keys of an EVS environment, the environment variables of an MWAA Serverless workflow, the memory strategies of an OpenSearch memory space and the filter of a budget.

These services are optional. Install the package of the service, such as `@notation/blueprints-aws-pcs`, and import the classes from its path, such as `@notation/aws/resources/pcs`.
