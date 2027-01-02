---
"@notation/aws": minor
---

Add 31 resources of 16 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-datasync`, and import its classes from the path of the service, such as `@notation/aws/resources/datasync`:

- `backup`: `BackupAccessPoint` and `BackupSelection`
- `backup-gateway`: `BackupGatewayGateway` and `BackupGatewayHypervisor`
- `bedrock-data-automation`: `BedrockDataAutomationLibrary` and `BedrockDataAutomationProject`
- `billingconductor`: `BillingConductorPricingRule`
- `codebuild`: `CodeBuildFleet` and `CodeBuildReportGroup`
- `codedeploy`: `CodeDeployApplication` and `CodeDeployDeploymentGroup`
- `database-migration-service`: `DatabaseMigrationServiceEndpoint` and `DatabaseMigrationServiceReplicationTask`
- `dataexchange`: `DataExchangeDataGrant` and `DataExchangeDataSet`
- `datasync`: `DataSyncAgent` and `DataSyncTask`
- `devops-agent`: `DevOpsAgentAgentSpace` and `DevOpsAgentRegisteredService`
- `directory-service`: `DirectoryServiceAdAssessment` and `DirectoryServiceCertificate`
- `emr`: `EMRStudio`
- `eventbridgev2`: `EventBridgeV2EventBus` and `EventBridgeV2EventSource`
- `global-accelerator`: `GlobalAcceleratorAccelerator` and `GlobalAcceleratorCustomRoutingAccelerator`
- `wafv2`: `WAFV2IPSet` and `WAFV2RegexPatternSet`
- `workspaces-web`: `WorkSpacesWebDataProtectionSettings`, `WorkSpacesWebIpAccessSettings` and `WorkSpacesWebSessionLogger`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
