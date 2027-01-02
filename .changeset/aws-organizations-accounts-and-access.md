---
"@notation/aws": minor
---

Add 9 resources for AWS accounts and who can use them. Install the package of a service, such as `@notation/blueprints-aws-organizations`, and import its classes from the path of the service, such as `@notation/aws/resources/organizations`:

- `identitystore`: `IdentityStoreUser`
- `organizations`: `OrganizationsAccount`, `OrganizationsDelegatedAdministrator`, `OrganizationsPolicyAttachment` and `OrganizationsResourcePolicy`
- `sso-admin`: `IAMIdentityCenterAccountAssignment`, `IAMIdentityCenterPermissionSetInlinePolicy`, `IAMIdentityCenterPermissionSetPermissionsBoundary` and `IAMIdentityCenterTrustedTokenIssuer`

Notation deletes an `OrganizationsAccount` only after you set `OnDelete` to `"CLOSE"` or `"REMOVE"`. Plans, logs and errors hide the personal data of an `IdentityStoreUser`, but the state stores it as plain text.

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
