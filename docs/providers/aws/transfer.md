# AWS Transfer Family

AWS Transfer Family moves files between your partners and Amazon S3 or Amazon EFS. These resources manage your own servers with their host keys and users, the access of directory groups to a server, web apps, AS2 partners, agreements and certificates, connectors to the servers of partners, and the workflows that process uploaded files.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                               | Status       |
| :------------------------------------------ | :---------------------------------------------------- | :----------- |
| [`TransferFamilyServer`](#server)           | An endpoint for SFTP, FTPS, FTP or AS2                | **Untested** |
| [`TransferFamilyAccess`](#directory-access) | The access of a group in Active Directory to a server | **Untested** |
| [`TransferFamilyProfile`](#as2)             | You or a partner, with the certificates for AS2       | **Untested** |
| [`TransferFamilyAgreement`](#as2)           | How a server receives AS2 messages from a partner     | **Untested** |
| [`TransferFamilyWorkflow`](#workflow)       | The steps that run after a file is uploaded           | **Untested** |
| [`TransferFamilyCertificate`](#certificate) | A certificate that signs or encrypts AS2 messages     | **Untested** |
| [`TransferFamilyConnector`](#connector)     | A connection to the server of a partner               | **Untested** |
| [`TransferFamilyHostKey`](#host-key)        | A key that identifies your SFTP server to its clients | **Untested** |
| [`TransferFamilyUser`](#user)               | Who can sign in to a server, and which files they see | **Untested** |
| [`TransferFamilySshPublicKey`](#user)       | A key with which a user signs in                      | **Untested** |
| [`TransferFamilyWebApp`](#web-app)          | A website where your users work with files in S3      | **Untested** |

Transfer Family is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-transfer")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/transfer`.

- **AWS assigns the IDs.** Read them from the outputs, such as `ServerId` and `ProfileId`. An [access](#directory-access) has no ID of its own.
- **`Tags` is an object**, such as `{ team: "orders" }`. Deploy removes a tag that isn't in your code.

## Server

A server is the endpoint that your partners connect to. This one accepts SFTP from the internet, and starts a [workflow](#workflow) for each upload:

```ts [infra/server.ts]
import { TransferFamilyServer } from "@notation/aws/resources/transfer";
import { archive } from "./uploads";

export const server = new TransferFamilyServer("transfer:server", {
  config: {
    EndpointType: "PUBLIC",
    Protocols: ["SFTP"],
    SecurityPolicyName: "TransferSecurityPolicy-2024-01",
    WorkflowDetails: {
      OnUpload: [
        {
          WorkflowId: archive.outputRef("WorkflowId"),
          ExecutionRole: "arn:aws:iam::123456789012:role/transfer-workflow",
        },
      ],
    },
  },
});
```

Deploy waits until the server is online. **A server costs money from the create to the delete, also while it is offline.** The outputs are `ServerId`, `Arn` and `HostKeyFingerprint`.

**Deleting a server deletes its users and host keys, and clients can't use its address any more.** Deploy and destroy ask you to approve this loss first. If a deploy stops during the create, look for the server in AWS before you deploy again, because AWS allows a second one.

### A server in your VPC

With the `EndpointType` `"VPC"`, `EndpointDetails` says where the server is:

```ts
EndpointType: "VPC",
EndpointDetails: {
  VpcId: "vpc-0123456789abcdef0",
  SubnetIds: ["subnet-0123456789abcdef0"],
  SecurityGroupIds: ["sg-0123456789abcdef0"],
  AddressAllocationIds: ["eipalloc-0123456789abcdef0"], // <- for clients on the internet
},
```

`AddressAllocationIds` needs one Elastic IP address for each subnet. AWS accepts them only for a server that is offline, so deploy creates the server, stops it, adds the addresses and starts it again.

### Changes that stop the server

**Deploy stops the server for a change that AWS only makes to a server that is offline, and then starts it again.** Clients can't connect for some minutes. These are changes of:

- `EndpointType`, `EndpointDetails` or `IpAddressType`
- `SftpPorts` in `ProtocolDetails`
- `SecurityPolicyName` from or to a policy for FIPS

If AWS refuses the change, deploy starts the server again and then fails. If the start fails too, the error says that the server is offline, and the next deploy that looks for drift starts it.

### Parameters

| Parameter                                                       | Description                                                                                                                        |
| :-------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `EndpointType`                                                  | Required. `"PUBLIC"`, `"VPC"`, or `"VPC_ENDPOINT"`, which AWS keeps only for old servers                                           |
| `Protocols`                                                     | Required. `"SFTP"`, `"FTPS"`, `"FTP"` and `"AS2"`. All but SFTP need a server in your VPC                                          |
| `State`                                                         | `"ONLINE"` (default) or `"OFFLINE"`                                                                                                |
| `Domain`                                                        | `"S3"` or `"EFS"`, where the files are. Can't change                                                                               |
| `IpAddressType`                                                 | `"IPV4"` (default) or `"DUALSTACK"`                                                                                                |
| `IdentityProviderType`, `IdentityProviderDetails`               | What knows the users. By default, `"SERVICE_MANAGED"`, which is Transfer Family itself. AWS doesn't move users to another provider |
| `Certificate`                                                   | The ARN of an ACM certificate for FTPS                                                                                             |
| `HostKey`                                                       | The private key that identifies the server, as a credential. AWS makes one if you leave it out                                     |
| `HostKeyStorageType`                                            | Where AWS keeps the first host key. Can't change                                                                                   |
| `SecurityPolicyName`                                            | Which algorithms the server accepts                                                                                                |
| `ProtocolDetails`                                               | Settings for each protocol, such as `SftpPorts` and `PassiveIp`                                                                    |
| `LoggingRole`, `StructuredLogDestinations`                      | The role for logs, and the ARN of the log group for structured logs                                                                |
| `PreAuthenticationLoginBanner`, `PostAuthenticationLoginBanner` | The text that clients show before and after they sign in                                                                           |
| `WorkflowDetails`                                               | The workflow for a complete upload (`OnUpload`), and for one that broke off (`OnPartialUpload`)                                    |
| `S3StorageOptions`                                              | Whether AWS speeds up lists of directories in S3                                                                                   |
| `Tags`                                                          | An object                                                                                                                          |

- **A new `HostKey` makes clients refuse the server**, because they remember the old key. To change it step by step, use a [`TransferFamilyHostKey`](#host-key) instead. Set `track` or `version` on the credential source, because deploy would otherwise send the key each time.
- Deploy doesn't notice if someone changes the host key or the security groups outside your code.
- Deploy keeps an `OnPartialUpload` that someone adds outside your code, and doesn't report it.
- AWS doesn't say how to remove most settings, so deploy refuses it. You can remove `State`, `IpAddressType`, `StructuredLogDestinations`, `OnUpload` and `Tags`.
- Deploy refuses another `VpcId` or other `SecurityGroupIds` for a server in a VPC. It also refuses another `EndpointType` or other `SubnetIds` for a server that has Elastic IP addresses, also if someone added them outside your code. Declare another server with a new ID instead, and move your clients to it.

## Directory access

A server with the `IdentityProviderType` `"AWS_DIRECTORY_SERVICE"` lets users sign in with their account of a Microsoft Active Directory. They also need an access for one of their groups, which says what they see:

```ts [infra/server.ts]
import { TransferFamilyAccess } from "@notation/aws/resources/transfer";

export const partners = new TransferFamilyAccess("transfer:partners", {
  config: {
    ServerId: "s-0123456789abcdef0",
    ExternalId: "S-1-5-21-1111111111-2222222222-3333333333-1234", // <- the SID of the group
    Role: "arn:aws:iam::123456789012:role/transfer-partners",
    HomeDirectoryType: "LOGICAL",
    HomeDirectoryMappings: [{ Entry: "/", Target: "/shop-uploads/partners" }],
  },
});
```

`HomeDirectoryType` is required, and each type has its own setting:

| `HomeDirectoryType` | Setting                 | What users see                                   |
| :------------------ | :---------------------- | :----------------------------------------------- |
| `"PATH"`            | `HomeDirectory`         | The real paths in S3 or EFS, from this directory |
| `"LOGICAL"`         | `HomeDirectoryMappings` | Only the paths that you map                      |

You can change from one type to the other. AWS doesn't say how to clear the setting of the old type, and it might still return it. Deploy ignores it, because AWS doesn't use it with the new type.

`Policy` limits the role further with an IAM policy as JSON, and `PosixProfile` has the user and group IDs for EFS. **Deploy refuses to remove either of them**, because AWS doesn't say how. If someone adds one outside your code, each update keeps it.

Deploy refuses an access that already exists, and a change of `ServerId` or `ExternalId`. Deleting the access doesn't delete files, but the group can't sign in any more.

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

`OnExceptionSteps` run if a step fails. To use the workflow, set it in `WorkflowDetails` of a [server](#server), together with a role.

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

| Resource         | Permissions of `transfer`                                                                                                                                                                                              |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server           | `CreateServer`, `DescribeServer`, `UpdateServer`, `StartServer`, `StopServer`, `DeleteServer`, and `iam:PassRole` for its roles. A server in a VPC also needs the permissions of `ec2` for VPC endpoints and addresses |
| Directory access | `CreateAccess`, `DescribeAccess`, `UpdateAccess`, `DeleteAccess`, and `iam:PassRole` for the role                                                                                                                      |
| Profile          | `CreateProfile`, `DescribeProfile`, `UpdateProfile`, `DeleteProfile`                                                                                                                                                   |
| Agreement        | `CreateAgreement`, `DescribeAgreement`, `UpdateAgreement`, `DeleteAgreement`, and `iam:PassRole` for the access role                                                                                                   |
| Workflow         | `CreateWorkflow`, `DescribeWorkflow`, `DeleteWorkflow`                                                                                                                                                                 |
| Certificate      | `ImportCertificate`, `DescribeCertificate`, `UpdateCertificate`, `DeleteCertificate`                                                                                                                                   |
| Connector        | `CreateConnector`, `DescribeConnector`, `UpdateConnector`, `DeleteConnector`, and `iam:PassRole` for its roles                                                                                                         |
| Host key         | `ImportHostKey`, `DescribeHostKey`, `UpdateHostKey`, `DeleteHostKey`, and `ExportHostKey` for an update of a key in Secrets Manager                                                                                    |
| User             | `CreateUser`, `DescribeUser`, `UpdateUser`, `DeleteUser`, and `iam:PassRole` for the role                                                                                                                              |
| SSH public key   | `ImportSshPublicKey`, `DeleteSshPublicKey`, `DescribeUser`                                                                                                                                                             |
| Web app          | `CreateWebApp`, `DescribeWebApp`, `UpdateWebApp`, `DeleteWebApp`, and `iam:PassRole` for the role                                                                                                                      |
| Every resource   | `TagResource`, `UntagResource`                                                                                                                                                                                         |
