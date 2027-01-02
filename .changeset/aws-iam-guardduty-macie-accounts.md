---
"@notation/aws": minor
---

Add 11 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- IAM: `IAMAccountAlias`, `IAMAccountPasswordPolicy`, `IAMOutboundWebIdentityFederation`, `IAMSSHPublicKey` and `IAMSigningCertificate`
- GuardDuty: `GuardDutyOrganizationAdminAccount`, `GuardDutyOrganizationConfiguration` and `GuardDutyMember`
- Macie: `Macie2Account`, `Macie2ClassificationJob` and `Macie2CustomDataIdentifier`

An AWS account has only one of some of these, such as the alias, the password policy and Macie in a region. Deploy fails if the account already has one, and doesn't take it over.

Removing `Macie2Account` deletes all findings, jobs and settings of Macie in the region. Deploy pauses Macie only with `CancelJobs: true`, because this cancels all its jobs for good.

GuardDuty and Macie are optional. Install the package of the service, such as `@notation/blueprints-aws-macie2`, and import the classes from its path, such as `@notation/aws/resources/macie2`.
