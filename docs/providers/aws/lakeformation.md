# AWS Lake Formation

AWS Lake Formation controls who can read the data of a data lake in Amazon S3. Notation manages registered S3 locations, saved tag expressions, row-level security policies and the connection to IAM Identity Center. It doesn't manage permission grants.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                          | Status       |
| :--------------------------------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`LakeFormationRegisteredLocation`](#registered-location)                    | An S3 path that Lake Formation controls          | **Untested** |
| [`LakeFormationLFTagExpression`](#tag-expression)                            | A saved expression of LF-Tags for grants         | **Untested** |
| [`LakeFormationRLSPolicy`](#row-level-security-policy)                       | A filter that decides which rows a user can read | **Untested** |
| [`LakeFormationIdentityCenterConfiguration`](#identity-center-configuration) | The connection to IAM Identity Center            | **Untested** |

Lake Formation is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lakeformation")
```

Import the classes from the path of the service, `@notation/aws/resources/lakeformation`.

**These resources decide who can read your data.** Check the access after each change, and before you destroy one of them.

Deploy fails if the resource already exists. A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code.

## Registered location

```ts [infra/lake.ts]
import { LakeFormationRegisteredLocation } from "@notation/aws/resources/lakeformation";

export const sales = new LakeFormationRegisteredLocation("sales", {
  config: {
    ResourceArn: "arn:aws:s3:::shop-lake/sales",
    RoleArn: "arn:aws:iam::123456789012:role/lake-access",
    HybridAccessEnabled: false,
    WithFederation: false,
    ExpectedResourceOwnerAccount: "123456789012",
  },
});
```

| Parameter                      | Description                                                                                  |
| :----------------------------- | :------------------------------------------------------------------------------------------- |
| `ResourceArn`                  | Required, fixed. The ARN of a bucket, or of a path in it                                     |
| `RoleArn`                      | Required. The role with which Lake Formation reads the path                                  |
| `HybridAccessEnabled`          | Required. `true` lets bucket policies give access too                                        |
| `WithFederation`               | Required. Whether the location is a federated resource                                       |
| `ExpectedResourceOwnerAccount` | Required. The account that owns the Glue tables of the path                                  |
| `WithPrivilegedAccess`         | Fixed. `true` gives the identity that deploys all Lake Formation permissions on the location |

Use your own role. Leave out `UseServiceLinkedRole`, because AWS can't update a location with the service-linked role.

Destroying the resource removes the registration and keeps the data in S3. Lake Formation then no longer gives access to the path.

## Tag expression

```ts [infra/lake.ts]
import { LakeFormationLFTagExpression } from "@notation/aws/resources/lakeformation";

export const publicSales = new LakeFormationLFTagExpression("public-sales", {
  config: {
    CatalogId: "123456789012",
    Name: "public-sales",
    Description: "Sales data without personal data",
    Expression: [
      { TagKey: "domain", TagValues: ["sales"] },
      { TagKey: "sensitivity", TagValues: ["public", "internal"] },
    ],
  },
});
```

All of the parameters are required. `CatalogId` and `Name` are fixed. `CatalogId` is usually your account ID. A table matches if it has one of the values of every key.

**A change of `Expression` immediately changes every grant that uses it. Destroying the expression removes those grants.**

## Row-level security policy

```ts [infra/lake.ts]
import { LakeFormationRLSPolicy } from "@notation/aws/resources/lakeformation";

export const europe = new LakeFormationRLSPolicy("europe", {
  config: {
    Name: "europe-only",
    AttachmentColumns: [{ Name: "region", Type: "string" }],
    FilterExpression: "region = 'EU'",
  },
});
```

All of the parameters are required, and only `FilterExpression` can change. The name isn't case-sensitive. Notation can't attach the policy to a table, so do that with another tool.

**Destroying the policy also removes its attachments.** A user without another policy can then read every row that their `SELECT` permission allows. A change of the filter affects every attachment.

## Identity Center configuration

There is one configuration for each Data Catalog. **Declare it in one stage only.**

```ts [infra/lake.ts]
import { LakeFormationIdentityCenterConfiguration } from "@notation/aws/resources/lakeformation";

export const identities = new LakeFormationIdentityCenterConfiguration(
  "identities",
  {
    config: {
      CatalogId: "123456789012",
      InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
      ExternalFiltering: { Status: "DISABLED", AuthorizedTargets: [] },
      ServiceIntegrations: [
        { Redshift: [{ RedshiftConnect: { Authorization: "DISABLED" } }] },
      ],
    },
  },
);
```

These parameters are required, and `CatalogId` and `InstanceArn` are fixed. `ExternalFiltering` and `ServiceIntegrations` are required because AWS doesn't document how to clear them. `ShareRecipients` is an optional list of accounts and organizations that can use the data. Removing it deletes the resource share.

Notation doesn't manage `ApplicationStatus`, which turns the connection on and off. An update might reset a value that you set outside Notation. The output is `ApplicationArn`.

Destroying the configuration ends the access of users who sign in through IAM Identity Center.

## Permissions

Deploy needs these permissions of `lakeformation`:

| Class                                      | Permissions                                                                                                     |
| :----------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| `LakeFormationRegisteredLocation`          | `RegisterResource`, `DescribeResource`, `UpdateResource`, `DeregisterResource`, and `iam:PassRole` for the role |
| `LakeFormationLFTagExpression`             | `CreateLFTagExpression`, `GetLFTagExpression`, `UpdateLFTagExpression`, `DeleteLFTagExpression`                 |
| `LakeFormationRLSPolicy`                   | `CreateRLSPolicy`, `GetRLSPolicy`, `UpdateRLSPolicy`, `DeleteRLSPolicy`                                         |
| `LakeFormationIdentityCenterConfiguration` | `CreateLakeFormationIdentityCenterConfiguration`, and the same with `Describe`, `Update` and `Delete`           |

Lake Formation also checks its own permissions. A tag expression needs `Grant with LF-Tags` on its tags. A row-level security policy needs `CREATE_RLS_POLICY` on the catalog, unless you deploy as a data lake administrator. The Identity Center configuration also needs permission to set up the application in IAM Identity Center, and to create a share in AWS RAM.
