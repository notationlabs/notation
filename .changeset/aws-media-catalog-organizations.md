---
"@notation/aws": minor
---

Add 26 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- DevOps Agent: `DevOpsAgentTrigger`
- IoT Wireless: `IoTWirelessDestination` and `IoTWirelessWirelessGatewayTask`
- MediaLive: `MediaLiveInputSecurityGroup` and `MediaLiveMultiplexProgram`
- MediaPackage v1: `MediaPackageChannel` and `MediaPackageOriginEndpoint`
- MediaPackage v2: `MediaPackageV2ChannelGroup`, `MediaPackageV2Channel` and `MediaPackageV2OriginEndpoint`
- Observability Admin: `ObservabilityAdminDatasetIntegration`
- Organizations: `OrganizationsOrganizationalUnit` and `OrganizationsPolicy`
- Private CA Connector for Active Directory: `PCAConnectorADServicePrincipalName` and `PCAConnectorADTemplateGroupAccessControlEntry`
- Private CA Connector for SCEP: `PCAConnectorSCEPConnector` and `PCAConnectorSCEPChallenge`
- Service Catalog: `ServiceCatalogConstraint`, `ServiceCatalogTagOption`, `ServiceCatalogBudgetAssociation`, `ServiceCatalogPortfolioPrincipalAssociation` and `ServiceCatalogServiceActionAssociation`
- Timestream: `TimestreamWriteDatabase` and `TimestreamWriteTable`
- Verified Permissions: `VerifiedPermissionsPolicyStore` and `VerifiedPermissionsIdentitySource`

All services are optional. Install the package of the service, such as `@notation/blueprints-aws-organizations`, and import the classes from its path, such as `@notation/aws/resources/organizations`.
