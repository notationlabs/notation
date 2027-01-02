---
"@notation/aws": minor
---

Add 25 resources of 11 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-comprehend`, and import its classes from the path of the service, such as `@notation/aws/resources/comprehend`:

- `auditmanager`: `AuditManagerAssessment` and `AuditManagerControl`
- `codeconnections`: `CodeConnectionsHost` and `CodeConnectionsRepositoryLink`
- `comprehend`: `ComprehendDocumentClassifier`, `ComprehendEntityRecognizer` and `ComprehendFlywheel`
- `connectcases`: `ConnectCasesDomain`
- `controltower`: `ControlTowerEnabledBaseline` and `ControlTowerEnabledControl`
- `eks`: `EKSAccessPolicyAssociation` and `EKSPodIdentityAssociation`
- `gamelift`: `GameLiftAlias` and `GameLiftBuild`
- `notifications`: `NotificationsChannel`, `NotificationsEventRule` and `NotificationsNotificationConfiguration`
- `observabilityadmin`: `ObservabilityAdminConnector` and `ObservabilityAdminTelemetryRule`
- `pca-connector-ad`: `PCAConnectorADConnector`, `PCAConnectorADDirectoryRegistration` and `PCAConnectorADTemplate`
- `service-catalog`: `ServiceCatalogPortfolioProductAssociation`, `ServiceCatalogProvisioningArtifact` and `ServiceCatalogTagOptionAssociation`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
