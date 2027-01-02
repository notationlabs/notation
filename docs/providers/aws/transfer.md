# AWS Transfer Family

AWS Transfer Family moves files between your partners and Amazon S3 or Amazon EFS. These resources manage AS2 partners, agreements and certificates, connectors to the servers of partners, the host keys and users of your own servers, web apps, and the workflows that process uploaded files.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                               | Status       |
| :------------------------------------------ | :---------------------------------------------------- | :----------- |
| [`TransferFamilyProfile`](#as2)             | You or a partner, with the certificates for AS2       | **Untested** |
| [`TransferFamilyAgreement`](#as2)           | How a server receives AS2 messages from a partner     | **Untested** |
| [`TransferFamilyWorkflow`](#workflow)       | The steps that run after a file is uploaded           | **Untested** |
| [`TransferFamilyCertificate`](#certificate) | A certificate that signs or encrypts AS2 messages     | **Untested** |
| [`TransferFamilyConnector`](#connector)     | A connection to the server of a partner               | **Untested** |
| [`TransferFamilyHostKey`](#host-key)        | A key that identifies your SFTP server to its clients | **Untested** |
| [`TransferFamilyUser`](#user)               | Who can sign in to a server, and which files they see | **Untested** |
| [`TransferFamilySshPublicKey`](#user)       | A key with which a user signs in                      | **Untested** |
| [`TransferFamilyWebApp`](#web-app)          | A website where your users work with files in S3      | **Untested** |

There are no resources for servers and directory access. Create them with another tool.

Transfer Family is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-transfer")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/transfer`.

- **AWS assigns the IDs.** Read them from the outputs, such as `ProfileId` and `ConnectorId`.
- **`Tags` is an object**, such as `{ team: "orders" }`. Deploy removes a tag that isn't in your code.

## AS2

AS2 is a protocol for sending business documents over HTTP. A `LOCAL` profile stands for you, and a `PARTNER` profile for the other company. An agreement connects the two on a server:

```ts [infra/partners.ts]
import {
  TransferFamilyAgreement,
  TransferFamilyProfile,
} from "@notation/aws/resources/transfer";

const shop = new TransferFamilyProfile("transfer:shop", {
  config: {
    As2Id: "shop",
    ProfileType: "LOCAL",
    CertificateIds: ["cert-0123456789abcdef0"],
  },
});

const supplier = new TransferFamilyProfile("transfer:supplier", {
  config: {
    As2Id: "supplier",
    ProfileType: "PARTNER",
    CertificateIds: ["cert-0fedcba9876543210"],
  },
});

export const invoices = new TransferFamilyAgreement("transfer:invoices", {
  config: {
    ServerId: "s-0123456789abcdef0",
    Description: "Invoices of the supplier",
    LocalProfileId: shop.outputRef("ProfileId"),
    PartnerProfileId: supplier.outputRef("ProfileId"),
    AccessRole: "arn:aws:iam::123456789012:role/transfer-as2",
    BaseDirectory: "/orders/invoices",
    Status: "ACTIVE",
    EnforceMessageSigning: "ENABLED",
  },
});
```

`CertificateIds` can have the IDs of [certificates](#certificate) that you declare. They and the `Tags` of a profile can change. Use `[]` for a profile without certificates.

Every parameter of an agreement except `ServerId` can change. Set either `BaseDirectory` or `CustomDirectories`. After you switch from one to the other, check the agreement in AWS. If each deploy plans the same change, AWS still returns the old setting.

**An agreement accepts unsigned messages by default.** Set `EnforceMessageSigning` to `"ENABLED"` to refuse them.

## Workflow

A workflow runs its steps in order for each uploaded file:

```ts [infra/uploads.ts]
import { TransferFamilyWorkflow } from "@notation/aws/resources/transfer";

export const archive = new TransferFamilyWorkflow("transfer:archive", {
  config: {
    Description: "Keep a copy of each upload",
    Steps: [
      {
        Type: "COPY",
        CopyStepDetails: {
          Name: "archive",
          DestinationFileLocation: {
            S3FileLocation: { Bucket: "shop-archive", Key: "uploads/" },
          },
          OverwriteExisting: "FALSE",
        },
      },
    ],
  },
});
```

`OnExceptionSteps` run if a step fails. To use the workflow, attach it to a server together with a role. Deploy doesn't do this.

**AWS can't change a workflow.** Only `Tags` can change. For other changes, declare a workflow with a new resource ID, attach it to your servers, then remove the old one. Deploy only checks that the workflow exists, and can't see whether its steps differ from your code.

## Certificate

Your own certificate needs its private key. Keep the key in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/partners.ts]
import { readFileSync } from "node:fs";
import { TransferFamilyCertificate } from "@notation/aws/resources/transfer";
import { sources } from "@notation/std/resources";

const signingKey = new sources.Env("transfer:signing-key", {
  // Without `track`, each deploy would try to replace the certificate.
  config: { key: "AS2_SIGNING_KEY", track: "hmac" },
});

export const signing = new TransferFamilyCertificate("transfer:signing", {
  config: {
    Usage: "SIGNING",
    Certificate: readFileSync("certificates/shop.pem", "utf8"),
    PrivateKey: signingKey.credentials.value,
  },
});
```

For a partner, leave out `PrivateKey`. If `Certificate` already has the chain, leave out `CertificateChain`.

Only `ActiveDate`, `InactiveDate`, `Description` and `Tags` can change, and deploy refuses to remove the first three after you set them. To renew a certificate, declare a second one with a new resource ID, add its output `CertificateId` to the profile, then remove the old one.

## Connector

A connector sends files to a partner over SFTP or AS2. This one uses SFTP:

```ts [infra/partners.ts]
import { TransferFamilyConnector } from "@notation/aws/resources/transfer";

export const warehouse = new TransferFamilyConnector("transfer:warehouse", {
  config: {
    Url: "sftp://files.example.com",
    AccessRole: "arn:aws:iam::123456789012:role/transfer-connector",
    SftpConfig: {
      UserSecretId:
        "arn:aws:secretsmanager:eu-west-1:123456789012:secret:warehouse-sftp",
      TrustedHostKeys: ["ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDEXAMPLE"],
    },
  },
});
```

`UserSecretId` names the secret in AWS Secrets Manager that holds the user name and the password or key. Don't put the values themselves in the config.

Set either `SftpConfig` or `As2Config`. To reach a server through your VPC, set `EgressConfig` and leave out `Url`. Deploy waits until the connector is active, and fails if AWS reports an error.

Everything can change, but deploy refuses to remove a setting after you set it, except `Tags`. The outputs are `ConnectorId` and `Arn`.

## Host key

Clients remember the host key of an SFTP server and refuse another one. To change the key step by step, add the new one next to the old one:

```ts [infra/uploads.ts]
import { TransferFamilyHostKey } from "@notation/aws/resources/transfer";
import { sources } from "@notation/std/resources";

const hostKey = new sources.Env("transfer:host-key-body", {
  config: { key: "SFTP_HOST_KEY", track: "hmac" },
});

export const hostKey2027 = new TransferFamilyHostKey("transfer:host-key", {
  config: {
    ServerId: "s-0123456789abcdef0",
    HostKeyBody: hostKey.credentials.value,
    Description: "Host key of 2027",
  },
});
```

`StorageType` `"SECRETS_MANAGER"` keeps the key in AWS Secrets Manager, encrypted with `KmsKey` if you set it. Deploy doesn't notice if someone changes `KmsKey`. You can't change `ServerId` or `HostKeyBody`, and deploy refuses to remove the other settings, except `Tags`.

**Destroying a host key breaks the connections of clients that only know this key.** If AWS keeps the key in Secrets Manager, it deletes that secret too.

## User

A user signs in to a server that keeps its own users, which has the identity provider `SERVICE_MANAGED`. This user signs in with an SSH key, and sees one folder of a bucket as `/`:

```ts [infra/uploads.ts]
import {
  TransferFamilySshPublicKey,
  TransferFamilyUser,
} from "@notation/aws/resources/transfer";

const ServerId = "s-0123456789abcdef0";

export const supplierUser = new TransferFamilyUser("transfer:supplier-user", {
  config: {
    ServerId,
    UserName: "supplier",
    Role: "arn:aws:iam::123456789012:role/transfer-uploads",
    HomeDirectoryType: "LOGICAL",
    HomeDirectoryMappings: [{ Entry: "/", Target: "/shop-uploads/supplier" }],
  },
});

export const supplierKey = new TransferFamilySshPublicKey(
  "transfer:supplier-key-2027",
  {
    config: {
      ServerId,
      UserName: supplierUser.outputRef("UserName"),
      SshPublicKeyBody: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAEXAMPLE supplier",
    },
  },
);
```

`Role` decides which files the user can reach. `Policy` limits it further for this user. `PosixProfile` has the IDs of the user and groups for files in Amazon EFS.

With `HomeDirectoryType: "PATH"`, which is the default, set `HomeDirectory` instead of `HomeDirectoryMappings`. You can switch from one type to the other.

**Deleting a user also deletes all their SSH keys**, including those that someone added in AWS. Deploy asks for approval first. The files stay.

Deploy refuses to remove `Policy`, `PosixProfile` or the home directory after you set them. AWS doesn't document whether an update clears them, so the user could keep more access than your code shows. Set another value instead. If someone sets one of them in AWS and your code never did, an update sends it back.

A key can't change. To rotate it, declare a second key with a new resource ID, wait until the supplier uses it, then remove the old one. Deploy fails if the user already has the key.

## Web app

A web app lets people browse, upload and download files in S3 in their browser. They sign in with IAM Identity Center:

```ts [infra/uploads.ts]
import { TransferFamilyWebApp } from "@notation/aws/resources/transfer";

export const files = new TransferFamilyWebApp("transfer:files", {
  config: {
    IdentityProviderDetails: {
      IdentityCenterConfig: {
        InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
        Role: "arn:aws:iam::123456789012:role/transfer-web-app",
      },
    },
    WebAppUnits: { Provisioned: 1 },
  },
});
```

**AWS charges for the units of a web app while it exists**, also when nobody uses it.

The output `WebAppEndpoint` is the address. Assign users and groups to the output `ApplicationArn` in IAM Identity Center, and give them access to the files with S3 Access Grants. Deploy doesn't do this. Set `AccessEndpoint` if you have an address of your own that leads to the web app.

To put the web app into a VPC, set `EndpointDetails` with the `VpcId`, the `SubnetIds`, and optionally `SecurityGroupIds` and `IpAddressType`.

- **AWS can't change `InstanceArn`, `VpcId`, `SecurityGroupIds` or `WebAppEndpointPolicy`**, or move a web app into or out of a VPC. Declare a second web app for that. Change the security groups of the VPC endpoint in Amazon VPC. Its ID is the output `VpcEndpointId`.
- **Deploy refuses to remove `AccessEndpoint`, `WebAppUnits` or `IpAddressType`**, because AWS doesn't document whether an update clears them. Set another value.
- **Deploy can't see `SecurityGroupIds`, `IpAddressType` and `WebAppEndpointPolicy` in AWS**, so it doesn't notice if they differ.
- **If a create ends without an answer, check the web apps in AWS before you deploy again.** AWS gives each web app a new ID, so Notation can't find the one that it may have created.

Notation doesn't manage the title and logo of a web app.

## Permissions

Deploy needs these permissions:

| Resource       | Permissions of `transfer`                                                                                                           |
| :------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| Profile        | `CreateProfile`, `DescribeProfile`, `UpdateProfile`, `DeleteProfile`                                                                |
| Agreement      | `CreateAgreement`, `DescribeAgreement`, `UpdateAgreement`, `DeleteAgreement`, and `iam:PassRole` for the access role                |
| Workflow       | `CreateWorkflow`, `DescribeWorkflow`, `DeleteWorkflow`                                                                              |
| Certificate    | `ImportCertificate`, `DescribeCertificate`, `UpdateCertificate`, `DeleteCertificate`                                                |
| Connector      | `CreateConnector`, `DescribeConnector`, `UpdateConnector`, `DeleteConnector`, and `iam:PassRole` for its roles                      |
| Host key       | `ImportHostKey`, `DescribeHostKey`, `UpdateHostKey`, `DeleteHostKey`, and `ExportHostKey` for an update of a key in Secrets Manager |
| User           | `CreateUser`, `DescribeUser`, `UpdateUser`, `DeleteUser`, and `iam:PassRole` for the role                                           |
| SSH public key | `ImportSshPublicKey`, `DeleteSshPublicKey`, `DescribeUser`                                                                          |
| Web app        | `CreateWebApp`, `DescribeWebApp`, `UpdateWebApp`, `DeleteWebApp`, and `iam:PassRole` for the role                                   |
| Every resource | `TagResource`, `UntagResource`                                                                                                      |
