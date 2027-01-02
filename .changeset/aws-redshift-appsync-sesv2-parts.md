---
"@notation/aws": minor
---

Add ten resources for Redshift, AppSync and SES. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Import the classes from the path of the service:

- `@notation/aws/resources/redshift`: `RedshiftClusterParameterGroup`, `RedshiftClusterSnapshot`, `RedshiftLogging` and `RedshiftSnapshotCopyConfiguration`
- `@notation/aws/resources/appsync`: `AppSyncGraphqlSchema`, `AppSyncAccessKey`, `AppSyncDomainNameApiAssociation` and `AppSyncSourceApiAssociation`
- `@notation/aws/resources/sesv2`: `SESv2ConfigurationSet` and `SESv2SuppressedDestination`

Deploy and destroy delete a Redshift snapshot only if `AllowDeletion` is `true`. `AppSyncAccessKey` makes an API key. The key is a credential for other resources, and the state has only its hash.
