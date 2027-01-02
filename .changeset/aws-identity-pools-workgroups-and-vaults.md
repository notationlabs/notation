---
"@notation/aws": minor
---

Add 11 AWS resources. Those of Athena and Backup are **Untested**, and none of the 11 has a Blood version.

- Cognito user pools: `CognitoUser`, `CognitoGroupMembership` and `CognitoManagedLoginBranding`
- Cognito identity pools: `CognitoIdentityPool` and `CognitoIdentityPoolRoles`. Install `@notation/blueprints-aws-cognito-identity`, and import them from `@notation/aws/resources/cognito-identity`
- Athena: `AthenaWorkGroup` and `AthenaCapacityReservation`
- Backup: `BackupVault`, `BackupVaultAccessPolicy`, `BackupVaultLockConfiguration` and `BackupVaultNotifications`

Deploy refuses to replace them. It makes a lock that nobody can remove only when you set `AcceptPermanentLock: true`.
