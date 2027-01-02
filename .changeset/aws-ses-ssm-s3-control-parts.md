---
"@notation/aws": minor
---

Add 11 resources to three AWS services. Import them from `@notation/aws/resources/<service>`:

- Amazon SES version 1 (`ses`): `SESConfigurationSet`, `SESConfigurationSetEventDestination`, `SESReceiptRuleSet` and `SESActiveReceiptRuleSet`
- Systems Manager (`ssm`): `SystemsManagerDefaultPatchBaseline`, `SystemsManagerPatchGroupRegistration`, `SystemsManagerDocumentPermission` and `SystemsManagerMaintenanceWindowTask`
- S3 Control (`s3-control`): `S3ControlAccessPointPolicy`, `S3ControlAccessGrantsInstance` and `S3ControlMultiRegionAccessPoint`

`SystemsManagerDocumentPermission` shares a document with every AWS account only if you set `Public: true`. The input of a `SystemsManagerMaintenanceWindowTask` comes from a credential or a file, and the state doesn't store it.

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
