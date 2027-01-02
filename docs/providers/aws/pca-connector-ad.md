# AWS Private CA Connector for Active Directory

This connector gives certificates from your private certificate authority to the users and computers of an Active Directory. Notation manages the name that the connector uses to sign in, and the groups that can use a certificate template. Create the directory registration, the connector and the template outside Notation first.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`PCAConnectorADServicePrincipalName`](#service-principal-name) | The name with which a connector signs in to the directory | **Untested** |
| [`PCAConnectorADTemplateGroupAccessControlEntry`](#group-access) | What a group can do with a template | **Untested** |

Private CA Connector for Active Directory is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pca-connector-ad")
```

Import the classes from the path of the service, `@notation/aws/resources/pca-connector-ad`.

## Service principal name

```ts [infra/directory.ts]
import { PCAConnectorADServicePrincipalName } from "@notation/aws/resources/pca-connector-ad";

export const principal = new PCAConnectorADServicePrincipalName(
  "directory:principal",
  {
    config: {
      DirectoryRegistrationArn:
        "arn:aws:pca-connector-ad:eu-west-1:123456789012:directory-registration/d-1234567890",
      ConnectorArn:
        "arn:aws:pca-connector-ad:eu-west-1:123456789012:connector/a1b2c3d4-5678-90ab-cdef-111111111111",
    },
  },
);
```

None of the parameters can change. With AD Connector, its service account needs permission to add and remove a service principal name on itself. After a delete, the connector can't sign in to the directory with Kerberos.

## Group access

A group is named by its security identifier (SID), which `Get-ADGroup` shows:

```ts [infra/directory.ts]
import { PCAConnectorADTemplateGroupAccessControlEntry } from "@notation/aws/resources/pca-connector-ad";

export const laptops = new PCAConnectorADTemplateGroupAccessControlEntry(
  "directory:laptops",
  {
    config: {
      TemplateArn:
        "arn:aws:pca-connector-ad:eu-west-1:123456789012:connector/a1b2c3d4-5678-90ab-cdef-111111111111/template/a1b2c3d4-5678-90ab-cdef-222222222222",
      GroupSecurityIdentifier: "S-1-5-21-1111111111-2222222222-3333333333-1234",
      GroupDisplayName: "Laptops",
      AccessRights: { Enroll: "ALLOW", AutoEnroll: "ALLOW" },
    },
  },
);
```

A group needs `Enroll` before it can have `AutoEnroll`. Deploy can change `GroupDisplayName` and `AccessRights`. Computers see a change only when they refresh their policies, which happens every 8 hours. A delete removes the entry, which can also be a `"DENY"`.

## Permissions

Deploy needs these permissions of `pca-connector-ad`:

- `CreateServicePrincipalName`, `GetServicePrincipalName` and `DeleteServicePrincipalName` for a service principal name
- `CreateTemplateGroupAccessControlEntry`, `GetTemplateGroupAccessControlEntry`, `UpdateTemplateGroupAccessControlEntry` and `DeleteTemplateGroupAccessControlEntry` for group access
