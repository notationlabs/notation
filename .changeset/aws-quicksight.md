---
"@notation/aws": minor
---

Add Amazon QuickSight as an optional AWS service, with the package `@notation/blueprints-aws-quicksight`. Import these classes from `@notation/aws/resources/quicksight`:

- `QuickSightNamespace`, `QuickSightGroup` and `QuickSightGroupMembership`
- `QuickSightCustomPermissions`, `QuickSightAccountCustomization`, `QuickSightApprovalPolicy`, `QuickSightDlpSetting` and `QuickSightLimitsProfile`
- `QuickSightSpace`, `QuickSightRefreshSchedule` and `QuickSightKnowledgeBaseRefreshSchedule`
- `QuickSightTemplateAlias`, `QuickSightThemeAlias` and `QuickSightVPCConnection`

They are all Untested, so deploy refuses to replace them. None of them has a Blood version.
