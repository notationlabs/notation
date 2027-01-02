---
"@notation/aws": minor
---

Add Amazon Connect, its Customer Profiles and AWS IoT SiteWise as optional services.

- Install `@notation/blueprints-aws-customer-profiles` and import `CustomerProfilesCalculatedAttributeDefinition`, `CustomerProfilesEventStream`, `CustomerProfilesIntegrationWorkflow`, `CustomerProfilesRecommender`, `CustomerProfilesRecommenderFilter`, `CustomerProfilesRecommenderSchema` and `CustomerProfilesSegmentDefinition` from `@notation/aws/resources/customer-profiles`.
- Install `@notation/blueprints-aws-connect` and import `ConnectContactFlowModuleVersion`, `ConnectContactFlowVersion`, `ConnectNotification`, `ConnectPredefinedAttribute`, `ConnectUseCase` and `ConnectWorkspacePage` from `@notation/aws/resources/connect`.
- Install `@notation/blueprints-aws-iotsitewise` and import `IoTSiteWiseAccessPolicy` and `IoTSiteWiseAsset` from `@notation/aws/resources/iotsitewise`.

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
