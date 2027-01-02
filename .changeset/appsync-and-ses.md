---
"@notation/aws": minor
---

Add AWS AppSync and Amazon SES as optional services.

- Install `@notation/blueprints-aws-appsync` and import `AppSyncApiCache`, `AppSyncChannelNamespace`, `AppSyncDataSource`, `AppSyncDomainName` and `AppSyncResolver` from `@notation/aws/resources/appsync`.
- Install `@notation/blueprints-aws-sesv2` and import `SESv2ConfigurationSetEventDestination`, `SESv2ContactList`, `SESv2CustomVerificationEmailTemplate`, `SESv2DedicatedIpPool`, `SESv2EmailTemplate`, `SESv2MultiRegionEndpoint` and `SESv2TenantResourceAssociation` from `@notation/aws/resources/sesv2`.

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
