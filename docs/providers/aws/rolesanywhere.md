# AWS IAM Roles Anywhere

With IAM Roles Anywhere, a server outside AWS gets temporary AWS credentials by showing a certificate, so it needs no access key. A trust anchor says which certificate authority (CA) AWS trusts. A profile says which IAM roles a server can then use.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                 | Status       |
| :------------------------------------------ | :-------------------------------------- | :----------- |
| [`RolesAnywhereTrustAnchor`](#trust-anchor) | A certificate authority that AWS trusts | **Untested** |
| [`RolesAnywhereProfile`](#profile)          | The roles and limits of a session       | **Untested** |

IAM Roles Anywhere is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-rolesanywhere")
```

Import the classes from the path of the service, `@notation/aws/resources/rolesanywhere`.

## Trust anchor

This trusts the CA whose certificate is in a file:

```ts [infra/servers.ts]
import { readFileSync } from "node:fs";
import { RolesAnywhereTrustAnchor } from "@notation/aws/resources/rolesanywhere";

export const officeCa = new RolesAnywhereTrustAnchor("office-ca", {
  config: {
    TrustAnchorName: "office-ca",
    Source: {
      sourceType: "CERTIFICATE_BUNDLE",
      sourceData: {
        x509CertificateData: readFileSync("office-ca.pem", "utf8"),
      },
    },
    Enabled: true,
  },
});
```

**Anyone with a certificate from this CA can ask for the roles of your profiles**, so limit each role's trust policy to the trust anchor and to the names of your servers. Use only the certificate of the CA, never its private key.

To renew the certificate, change `x509CertificateData`. A trust anchor takes up to 2 certificates, so both the old and the new one can be valid for a while. This resource can't use an AWS Private CA, because `acmPcaArn` can't change after the create.

Once it is set, `CrlDpRevocationEnabled` can change but not be removed. If you turn it on, AWS checks the revocation lists that the certificates name, and refuses a server when it can't get one.

## Profile

A profile names the roles, and can limit what a session may do:

```ts [infra/servers.ts]
import { RolesAnywhereProfile } from "@notation/aws/resources/rolesanywhere";

export const backups = new RolesAnywhereProfile("backups", {
  config: {
    ProfileName: "backups",
    RoleArns: ["arn:aws:iam::123456789012:role/office-backups"],
    DurationSeconds: 3600,
    Enabled: true,
  },
});
```

The role must trust `rolesanywhere.amazonaws.com` for `sts:AssumeRole`, `sts:SetSourceIdentity` and `sts:TagSession`. `SessionPolicy` and `ManagedPolicyArns` take permissions away from a session, and never add any.

Once they are set, `SessionPolicy`, `ManagedPolicyArns`, `DurationSeconds`, `AcceptRoleSessionName` and `TipConfiguration` can change but not be removed. Notation doesn't manage the attribute mappings of a profile.

The credential helper of AWS on your server needs the outputs `TrustAnchorArn` and `ProfileArn`, and the ARN of the role.

## What both have in common

- **`Enabled` is only set at creation.** Deploy refuses a change of it and can't see one. To stop all sessions quickly, disable the trust anchor or the profile in AWS, and leave the code as it is.
- Deploy treats `NotificationSettings` of a trust anchor and `RequireInstanceProperties` of a profile in the same way.
- AWS finds them by an ID that it assigns, so you can change their names. An `AliasName` must be unique for each type, and you can remove it.
- After a destroy, servers can't get new credentials through the resource.
- `Tags` is an object, such as `{ team: "network" }`. Deploy removes a tag that isn't in your code.

## Permissions

Deploy needs the permissions of `rolesanywhere` to create, get, update and delete each resource that you declare, such as `rolesanywhere:CreateProfile`, `rolesanywhere:GetProfile`, `rolesanywhere:UpdateProfile` and `rolesanywhere:DeleteProfile`. It also needs `rolesanywhere:ListTagsForResource`, `rolesanywhere:TagResource` and `rolesanywhere:UntagResource`, and `iam:PassRole` for the roles of a profile.
