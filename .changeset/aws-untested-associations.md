---
"@notation/aws": minor
---

Add 26 resources for optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-workmail`, and import its classes from the path of the service, such as `@notation/aws/resources/workmail`:

- `chatbot`: `ChatbotConfigurationAssociation`
- `comprehend`: `ComprehendEndpoint`
- `connect`: `ConnectContactFlow`, `ConnectContactFlowModule`, `ConnectIntegrationAssociation`, `ConnectLexBotAssociation`, `ConnectAnalyticsDataAssociation` and `ConnectWorkspaceMedia`
- `cost-and-usage-report-service`: `CostAndUsageReportDefinition`
- `database-migration-service`: `DatabaseMigrationServiceConnection`
- `fms`: `FirewallManagerResourceSetAssociation`
- `gamelift`: `GameLiftScalingPolicy`
- `glue`: `GlueDevEndpoint`
- `imagebuilder`: `ImageBuilderLifecyclePolicy`
- `iotsitewise`: `IoTSiteWiseAssetAssociation`
- `kinesis-video`: `KinesisVideoStream`
- `lightsail`: `LightsailLoadBalancer`, without its instances
- `notifications`: `NotificationsNotificationHub`
- `s3vectors`: `S3VectorsVectorBucketPolicy`
- `storage-gateway`: `StorageGatewayAutomaticTapeCreationPolicy`
- `support-app`: `SupportAppSlackWorkspaceConfiguration`
- `transcribe`: `TranscribeMedicalVocabulary`
- `workmail`: `WorkMailAccessControlRule`, `WorkMailGroupMembership`, `WorkMailMailboxPermission` and `WorkMailResourceDelegate`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
