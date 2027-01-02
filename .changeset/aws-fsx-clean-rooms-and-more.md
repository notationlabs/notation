---
"@notation/aws": minor
---

Add 27 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- Amazon FSx: `FSxBackup`, `FSxSnapshot`, `FSxDataRepositoryAssociation` and `FSxS3AccessPointAttachment`
- Clean Rooms: `CleanRoomsMembership`, `CleanRoomsConfiguredTableAnalysisRule`, `CleanRoomsConfiguredTableAssociationAnalysisRule`, `CleanRoomsIntermediateTableAnalysisRule` and `CleanRoomsPrivacyBudgetTemplate`
- CloudWatch Application Insights: `ApplicationInsightsApplication`, `ApplicationInsightsComponent`, `ApplicationInsightsLogPattern` and `ApplicationInsightsWorkload`
- Managed Service for Prometheus: `AMPRuleGroupsNamespace`, `AMPAlertManagerDefinition`, `AMPLoggingConfiguration` and `AMPQueryLoggingConfiguration`
- Timestream for InfluxDB: `TimestreamInfluxDBDbInstance`, `TimestreamInfluxDBDbCluster` and `TimestreamInfluxDBDbBackup`
- IAM Identity Center: `IAMIdentityCenterApplicationAssignment`, `IAMIdentityCenterAWSManagedPolicyAttachment`, `IAMIdentityCenterCustomerManagedPolicyAttachment` and `IAMIdentityCenterInstanceAccessControlAttributeConfiguration`
- Route 53 Recovery Readiness: `Route53RecoveryReadinessCell`, `Route53RecoveryReadinessRecoveryGroup` and `Route53RecoveryReadinessReadinessCheck`

All these services are optional. Install the package of the service, such as `@notation/blueprints-aws-fsx`, and import the classes from its path, such as `@notation/aws/resources/fsx`.
