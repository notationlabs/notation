---
"@notation/aws": minor
---

Add 23 resources for Amazon Connect, to import from `@notation/aws/resources/connect` after you install `@notation/blueprints-aws-connect`:

- The instance: `ConnectInstance`, `ConnectApprovedOrigin`, `ConnectSecurityKey` and `ConnectLambdaFunctionAssociation`
- Contact points and hours: `ConnectPhoneNumber`, `ConnectEmailAddress` and `ConnectHoursOfOperationOverride`
- Users: `ConnectUser`, `ConnectUserHierarchyGroup` and `ConnectQuickConnect`
- Flows: `ConnectContactFlowAlias`, `ConnectContactFlowModuleAlias`, `ConnectPrompt`, `ConnectVocabulary`, `ConnectDataTable` and `ConnectTaskTemplate`
- Rules and analytics: `ConnectRule`, `ConnectExtractionDefinition`, `ConnectMetric`, `ConnectAnalyticsWidget` and `ConnectAnalyticsDashboard`
- Workspaces: `ConnectView` and `ConnectWorkspace`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
