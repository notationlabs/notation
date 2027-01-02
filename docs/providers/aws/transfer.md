# AWS Transfer Family

AWS Transfer Family moves files between your partners and Amazon S3 or Amazon EFS. These resources manage AS2 partners and agreements, and the workflows that process uploaded files.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                 | Manages                                           | Status       |
| :------------------------------------ | :------------------------------------------------ | :----------- |
| [`TransferFamilyProfile`](#as2)       | You or a partner, with the certificates for AS2   | **Untested** |
| [`TransferFamilyAgreement`](#as2)     | How a server receives AS2 messages from a partner | **Untested** |
| [`TransferFamilyWorkflow`](#workflow) | The steps that run after a file is uploaded       | **Untested** |

There are no resources for servers, users, directory access and web apps. Create them with another tool.

Transfer Family is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-transfer")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/transfer`.

- **AWS assigns the IDs.** Read them from the outputs `ProfileId`, `AgreementId` and `WorkflowId`.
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

`CertificateIds` and `Tags` of a profile can change. Use `[]` for a profile without certificates.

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

## Permissions

Deploy needs these permissions:

| Resource       | Permissions of `transfer`                                                                                            |
| :------------- | :------------------------------------------------------------------------------------------------------------------- |
| Profile        | `CreateProfile`, `DescribeProfile`, `UpdateProfile`, `DeleteProfile`                                                 |
| Agreement      | `CreateAgreement`, `DescribeAgreement`, `UpdateAgreement`, `DeleteAgreement`, and `iam:PassRole` for the access role |
| Workflow       | `CreateWorkflow`, `DescribeWorkflow`, `DeleteWorkflow`                                                               |
| Every resource | `TagResource`, `UntagResource`                                                                                       |
