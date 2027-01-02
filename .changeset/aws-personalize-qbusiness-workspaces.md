---
"@notation/aws": minor
---

Add 24 AWS resources, which are all **Untested**. None has a Blood version.

- Personalize: `PersonalizeDatasetGroup`, `PersonalizeSchema`, `PersonalizeDataset`, `PersonalizeEventTracker`, `PersonalizeSolution`, `PersonalizeCampaign`, `PersonalizeRecommender` and `PersonalizeFilter`
- Q Business: `QBusinessApplication`, `QBusinessIndex`, `QBusinessRetriever`, `QBusinessPlugin`, `QBusinessChatResponseConfiguration`, `QBusinessGroup` and `QBusinessDataAccessor`
- Route 53 Resolver: `Route53ResolverResolverRuleAssociation` and `Route53ResolverResolverQueryLogConfigAssociation`
- WorkSpaces: `WorkSpacesWorkspaceImage`, `WorkSpacesWorkspaceBundle`, `WorkSpacesConnectClientAddIn`, `WorkSpacesAgenticContext`, `WorkSpacesAgentEnforcedPolicy`, `WorkSpacesWorkspaceEnforcedPolicy` and `WorkSpacesAgenticPersonaConfiguration`

The services are optional. Install the package of the service, such as `@notation/blueprints-aws-personalize`, and import the classes from its path, such as `@notation/aws/resources/personalize`.
