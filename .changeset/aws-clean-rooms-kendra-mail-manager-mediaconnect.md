---
"@notation/aws": minor
---

Add 32 resources for 4 optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-kendra`, and import its classes from the path of the service, such as `@notation/aws/resources/kendra`:

- `cleanrooms`: `CleanRoomsCollaboration`, `CleanRoomsConfiguredTable`, `CleanRoomsConfiguredTableAssociation`, `CleanRoomsAnalysisTemplate`, `CleanRoomsIntermediateTable`, `CleanRoomsIdNamespaceAssociation`, `CleanRoomsIdMappingTable` and `CleanRoomsConfiguredAudienceModelAssociation`
- `kendra`: `KendraIndex`, `KendraDataSource`, `KendraFaq`, `KendraThesaurus`, `KendraQuerySuggestionsBlockList`, `KendraFeaturedResultsSet`, `KendraAccessControlConfiguration` and `KendraExperience`
- `mailmanager`: `MailManagerIngressPoint`, `MailManagerTrafficPolicy`, `MailManagerRuleSet`, `MailManagerArchive`, `MailManagerRelay`, `MailManagerAddressList`, `MailManagerAddonSubscription` and `MailManagerAddonInstance`
- `mediaconnect`: `MediaConnectFlow`, `MediaConnectGateway`, `MediaConnectBridge`, `MediaConnectRouterNetworkInterface`, `MediaConnectRouterInput`, `MediaConnectRouterOutput`, `MediaConnectSourceEndpoint` and `MediaConnectDestinationEndpoint`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
