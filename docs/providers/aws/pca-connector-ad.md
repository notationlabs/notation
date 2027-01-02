# AWS Private CA Connector for Active Directory

This connector gives certificates from your private certificate authority to the users and computers of an Active Directory. Notation manages the registration of the directory, the connector, the name with which it signs in, the certificate templates, and the groups that can use a template. Create the directory and the certificate authority first.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`PCAConnectorADDirectoryRegistration`](#directory-registration) | The permission to use a directory | **Untested** |
| [`PCAConnectorADConnector`](#connector) | The link between a directory and a certificate authority | **Untested** |
| [`PCAConnectorADTemplate`](#template) | What the certificates contain | **Untested** |
| [`PCAConnectorADServicePrincipalName`](#service-principal-name) | The name with which a connector signs in to the directory | **Untested** |
| [`PCAConnectorADTemplateGroupAccessControlEntry`](#group-access) | What a group can do with a template | **Untested** |

Private CA Connector for Active Directory is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pca-connector-ad")
```

Import the classes from the path of the service, `@notation/aws/resources/pca-connector-ad`.

`Tags` of a registration, a connector or a template is an object, such as `{ team: "it" }`. Deploy removes a tag that isn't in your code.

## Directory registration

The registration lets the service use your directory:

```ts [infra/directory.ts]
import { PCAConnectorADDirectoryRegistration } from "@notation/aws/resources/pca-connector-ad";

export const registration = new PCAConnectorADDirectoryRegistration(
  "directory:registration",
  { config: { DirectoryId: "d-1234567890" } },
);
```

The directory is an active AWS Managed Microsoft AD of your own account, or an AD Connector. For AD Connector, first delegate the permissions that AWS lists to its service account.

Only `Tags` can change. A directory can have one registration, and deploy refuses one that already exists. If someone else registers the directory just before deploy does, deploy can take the registration over, and a later destroy removes it.

## Connector

```ts [infra/directory.ts]
import { PCAConnectorADConnector } from "@notation/aws/resources/pca-connector-ad";

export const connector = new PCAConnectorADConnector("directory:connector", {
  config: {
    DirectoryId: registration.outputRef("DirectoryId"),
    CertificateAuthorityArn:
      "arn:aws:acm-pca:eu-west-1:123456789012:certificate-authority/a1b2c3d4-5678-90ab-cdef-222222222222",
    VpcInformation: { SecurityGroupIds: ["sg-0123456789abcdef0"] },
  },
});
```

The certificate authority must be active, have a common name, and be shared with `pca-connector-ad.amazonaws.com` through AWS RAM. The security groups must be in the VPC of the directory and open TCP port 443.

Only `Tags` can change. AWS doesn't repair a registration or a connector that failed. Solve the cause, remove the resource from your code, deploy, and then add it again. After you destroy a connector, computers can't get certificates from it.

## Template

This template gives each computer a certificate for its DNS name:

```ts [infra/directory.ts]
import { PCAConnectorADTemplate } from "@notation/aws/resources/pca-connector-ad";

export const computers = new PCAConnectorADTemplate("directory:computers", {
  config: {
    ConnectorArn: connector.outputRef("ConnectorArn"),
    Name: "Computers",
    Definition: {
      TemplateV2: {
        CertificateValidity: {
          ValidityPeriod: { PeriodType: "YEARS", Period: 1 },
          RenewalPeriod: { PeriodType: "WEEKS", Period: 6 },
        },
        PrivateKeyAttributes: {
          KeySpec: "KEY_EXCHANGE",
          MinimalKeyLength: 2048,
        },
        PrivateKeyFlags: { ClientVersion: "WINDOWS_SERVER_2012" },
        EnrollmentFlags: {},
        SubjectNameFlags: { SanRequireDns: true },
        GeneralFlags: { AutoEnrollment: true, MachineType: true },
        Extensions: {
          KeyUsage: {
            UsageFlags: { DigitalSignature: true, KeyEncipherment: true },
          },
        },
      },
    },
  },
});
```

Set exactly one of `TemplateV2`, `TemplateV3` and `TemplateV4`. Set at least one option for the subject name.

Deploy can change `Definition` and `Tags`. Computers see the change within 8 hours, and **existing certificates stay as they are**. To issue them again, use `ReenrollAllCertificateHolders` of the AWS API.

Deploy refuses a template that already exists on the connector. If someone else creates one with the same name just before deploy does, deploy can take it over, and a later destroy removes it. Certificates remain valid after you destroy their template.

## Service principal name

```ts [infra/directory.ts]
import { PCAConnectorADServicePrincipalName } from "@notation/aws/resources/pca-connector-ad";

export const principal = new PCAConnectorADServicePrincipalName(
  "directory:principal",
  {
    config: {
      DirectoryRegistrationArn: registration.outputRef(
        "DirectoryRegistrationArn",
      ),
      ConnectorArn: connector.outputRef("ConnectorArn"),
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

- `CreateDirectoryRegistration`, `GetDirectoryRegistration`, `ListDirectoryRegistrations` and `DeleteDirectoryRegistration` for a directory registration
- `CreateConnector`, `GetConnector` and `DeleteConnector` for a connector
- `CreateTemplate`, `GetTemplate`, `ListTemplates`, `UpdateTemplate` and `DeleteTemplate` for a template
- `ListTagsForResource`, `TagResource` and `UntagResource` for these three
- `CreateServicePrincipalName`, `GetServicePrincipalName` and `DeleteServicePrincipalName` for a service principal name
- `CreateTemplateGroupAccessControlEntry`, `GetTemplateGroupAccessControlEntry`, `UpdateTemplateGroupAccessControlEntry` and `DeleteTemplateGroupAccessControlEntry` for group access

A connector also needs permissions of other services, such as `acm-pca:PutPolicy`, `ds:AuthorizeApplication`, `ec2:CreateVpcEndpoint` and `ec2:DeleteVpcEndpoints`. AWS's guide for the connector has the full policy.
