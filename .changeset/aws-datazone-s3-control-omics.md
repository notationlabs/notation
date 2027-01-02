---
"@notation/aws": minor
---

Add seven optional AWS services. Install the package of each one that you use, and import its classes from `@notation/aws/resources/<service>`:

- Amazon DataZone (`datazone`): `DataZoneFormType`, `DataZoneAssetType`, `DataZoneGlossary`, `DataZoneDesignation` and `DataZoneSubscriptionGrant`
- WorkSpaces Secure Browser (`workspaces-web`): `WorkSpacesWebBrowserSettings`, `WorkSpacesWebUserSettings`, `WorkSpacesWebNetworkSettings`, `WorkSpacesWebTrustStore` and `WorkSpacesWebUserAccessLoggingSettings`
- S3 access points and Access Grants (`s3-control`): `S3ControlAccessPoint`, `S3ControlObjectLambdaAccessPoint`, `S3ControlAccessGrantsLocation` and `S3ControlAccessGrant`
- Amazon Q in Connect (`qconnect`): `QConnectAssistantAssociation`, `QConnectContentAssociation`, `QConnectAIPromptVersion`, `QConnectAIGuardrailVersion` and `QConnectAIAgentVersion`
- AWS HealthOmics (`omics`): `OmicsVariantStore`, `OmicsAnnotationStore`, `OmicsAnnotationStoreVersion` and `OmicsConfiguration`
- AWS Private CA (`acm-pca`): `ACMPCACertificateAuthority`, `ACMPCAPermission` and `ACMPCACertificateAuthorityAssociation`
- IAM Access Analyzer (`accessanalyzer`): `AccessAnalyzerArchiveRule`

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
