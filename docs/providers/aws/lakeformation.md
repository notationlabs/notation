# AWS Lake Formation

AWS Lake Formation controls who can read the data of a data lake in Amazon S3. Notation manages who has which permissions, the tags that permissions can depend on, filters of rows and columns, registered S3 locations and the connection to IAM Identity Center.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`LakeFormationDataLakeSettings`](#data-lake-settings) | The administrators and settings of a Data Catalog | **Untested** |
| [`LakeFormationRegisteredLocation`](#registered-location) | An S3 path that Lake Formation controls | **Untested** |
| [`LakeFormationPermissionGrant`](#permission-grant) | The permissions of one principal on one resource | **Untested** |
| [`LakeFormationDataCellsFilter`](#data-cells-filter) | The rows and columns of a table that a grant gives access to | **Untested** |
| [`LakeFormationLFTag`](#lf-tag) | A tag and its possible values | **Untested** |
| [`LakeFormationLFTagAssignment`](#lf-tag-assignment) | The tags of a database, a table or columns | **Untested** |
| [`LakeFormationLFTagExpression`](#tag-expression) | A saved expression of LF-Tags for grants | **Untested** |
| [`LakeFormationRLSPolicy`](#row-level-security-policy) | A filter that decides which rows a user can read | **Untested** |
| [`LakeFormationIdentityCenterConfiguration`](#identity-center-configuration) | The connection to IAM Identity Center | **Untested** |

Lake Formation is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lakeformation")
```

Import the classes from the path of the service, `@notation/aws/resources/lakeformation`.

**These resources decide who can read your data.** Check the access after each change, and before you destroy one of them.

Deploy fails if the resource already exists, except for the [data lake settings](#data-lake-settings), which every catalog has. If a create is interrupted, the resource might exist without Notation knowing it. Remove it in Lake Formation before you deploy again.

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code.

## Data lake settings

`LakeFormationDataLakeSettings` is **Untested**. It names the administrators of the whole Data Catalog, so **a wrong change can lock everyone out.** Declare it in one stage only, and include the role that deploys:

```ts [infra/lake.ts]
import { LakeFormationDataLakeSettings } from "@notation/aws/resources/lakeformation";

export const settings = new LakeFormationDataLakeSettings("lake-settings", {
  config: {
    CatalogId: "123456789012",
    DataLakeAdmins: [
      {
        DataLakePrincipalIdentifier: "arn:aws:iam::123456789012:role/deploy",
      },
    ],
    CreateDatabaseDefaultPermissions: [], // ← only Lake Formation controls new databases
    CreateTableDefaultPermissions: [],
  },
});
```

`CatalogId` is required and fixed. It is usually your account ID.

| Parameter | Description |
| :--- | :--- |
| `DataLakeAdmins` | 1 to 30 IAM users and roles that control all of Lake Formation |
| `ReadOnlyAdmins` | Up to 30 IAM users and roles that can see everything, but change nothing |
| `CreateDatabaseDefaultPermissions`, `CreateTableDefaultPermissions` | Who gets access to a new database or table. `[]`, or `ALL` for `IAM_ALLOWED_PRINCIPALS` to leave the access to IAM |
| `Parameters` | Such as `{ CROSS_ACCOUNT_VERSION: "4" }` |
| `TrustedResourceOwners` | The accounts that can see the ARNs of your users in their logs |
| `AllowExternalDataFiltering`, `ExternalDataFilteringAllowList` | Whether Amazon EMR clusters can filter data, and of which accounts |
| `AllowFullTableExternalDataAccess`, `AuthorizedSessionTagValueList` | How other query engines get credentials |
| `IdpSettings` | The access of sessions that have an identity from an identity provider |

Deploy keeps each setting that your code leaves out, and each member of `Parameters` and `IdpSettings`. If you remove a setting from your code, it keeps its value.

**Deploy refuses to remove an entry that it didn't add** from `DataLakeAdmins`, `ReadOnlyAdmins`, `TrustedResourceOwners`, `ExternalDataFilteringAllowList`, `AuthorizedSessionTagValueList` or `IdpSettings.Scope`. If someone else adds an entry, it stays, and deploy doesn't report it while your code stays the same. The next time that you change the settings in your code, deploy stops and names the entry. Add it to your code, or remove it in Lake Formation.

Lake Formation can only write all settings together, and has no way to check that nobody else writes. Deploy reads the settings just before it writes them. A change that someone makes in between is lost, so don't change the settings elsewhere during a deploy.

**Destroying the resource changes nothing.** The administrators and the settings stay, because without them nobody could manage the catalog.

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

## Permission grant

`LakeFormationPermissionGrant` is **Untested**. It gives one principal permissions on one resource:

```ts [infra/lake.ts]
import { LakeFormationPermissionGrant } from "@notation/aws/resources/lakeformation";

export const analystOrders = new LakeFormationPermissionGrant("analyst-orders", {
  config: {
    CatalogId: "123456789012",
    Principal: {
      DataLakePrincipalIdentifier: "arn:aws:iam::123456789012:role/analyst",
    },
    Resource: { Table: { DatabaseName: "sales", Name: "orders" } },
    Permissions: ["SELECT", "DESCRIBE"],
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `CatalogId` | Required, fixed. Usually your account ID |
| `Principal` | Required, fixed. Such as the ARN of a role, or the ID of another account |
| `Resource` | Required, fixed. Exactly one of `Catalog`, `Database`, `Table`, `TableWithColumns`, `DataLocation`, `DataCellsFilter`, `LFTag`, `LFTagPolicy`, `LFTagExpression`, `RLSPolicy`, `UserDefinedFunction` and `AnyResource` |
| `Condition` | Fixed. An `Expression` in Cedar about the attributes of the principal |
| `Permissions` | Required. What the principal can do |
| `PermissionsWithGrantOption` | The permissions of `Permissions` that the principal can give to others |

Write the names of databases and tables in lowercase, as Glue stores them.

**Deploy manages only the permissions in your code.** It leaves the others of the principal alone, and destroy revokes only these. Create fails if the principal already has one of them. If you add one to `Permissions` later that the principal already has, deploy takes it over, and destroy then revokes it.

When you remove a permission from only `PermissionsWithGrantOption`, **the principal loses the permission for a moment**. AWS doesn't document a way to revoke only the option, so deploy revokes the permission and grants it again.

Permissions can also come from the settings of new databases and tables, from IAM, and from LF-Tags. This resource doesn't see or revoke those.

## Data cells filter

`LakeFormationDataCellsFilter` is **Untested**. A principal with a `SELECT` permission on the filter can read only its rows and columns of the table:

```ts [infra/lake.ts]
import { LakeFormationDataCellsFilter } from "@notation/aws/resources/lakeformation";

export const europeanOrders = new LakeFormationDataCellsFilter("orders-europe", {
  config: {
    TableCatalogId: "123456789012",
    DatabaseName: "sales",
    TableName: "orders",
    Name: "europe",
    RowFilter: { FilterExpression: "region = 'EU'" },
    ColumnWildcard: { ExcludedColumnNames: ["email"] }, // ← all columns but this one
  },
});
```

The first five parameters are required, and only `RowFilter` of them can change. Use `RowFilter: { AllRowsWildcard: {} }` for all rows. Set either `ColumnWildcard`, or `ColumnNames` with a list of the columns. Notation can't set `VersionId`.

**A change immediately affects every grant on the filter.** Destroying the filter ends the access that was granted through it.

## LF-Tag

`LakeFormationLFTag` is **Untested**. An LF-Tag is a key with a list of values. You assign it to databases, tables and columns, and then grant permissions on everything that has a value:

```ts [infra/lake.ts]
import { LakeFormationLFTag } from "@notation/aws/resources/lakeformation";

export const sensitivity = new LakeFormationLFTag("lf-tag:sensitivity", {
  config: {
    CatalogId: "123456789012",
    TagKey: "sensitivity",
    TagValues: ["public", "internal"],
  },
});
```

All of the parameters are required, and only `TagValues` can change. The key and the values must be in lowercase, because Lake Formation stores them that way.

**Deploy adds values, and refuses to remove one.** The removal can take away the permissions that were granted with the value. Remove the value in Lake Formation first, then from your code. Deploy leaves the values alone that someone else added.

**Destroying the tag** removes it from everything that has it, and with it the permissions that were granted through the tag.

## LF-Tag assignment

`LakeFormationLFTagAssignment` is **Untested**. It gives a database, a table or columns a value for each LF-Tag:

```ts [infra/lake.ts]
import { LakeFormationLFTagAssignment } from "@notation/aws/resources/lakeformation";

export const orderEmails = new LakeFormationLFTagAssignment("orders-email-tags", {
  config: {
    CatalogId: "123456789012",
    Resource: {
      TableWithColumns: {
        DatabaseName: "sales",
        Name: "orders",
        ColumnNames: ["email"],
      },
    },
    LFTags: { sensitivity: "internal" },
  },
});
```

All of the parameters are required, and only `LFTags` can change. `Resource` is one `Database: { Name }`, one `Table: { DatabaseName, Name }`, or `TableWithColumns`. The tags must be in the same account as the resource. A tag must exist before you assign it. If your code declares the tag too, set `CatalogId` of the assignment to `sensitivity.outputRef("CatalogId")`, so that deploy creates the tag first.

**A tag decides who can read the data.** A table has the tags of its database, and a column those of its table, unless it has a value of its own.

Deploy manages only the tags in `LFTags`. It leaves the other tags of the resource alone. Create fails if the resource already has one of the tags directly, and an update fails if it has another value that deploy didn't assign. Destroy removes a tag only if it still has the value from your code. The resource can then inherit another value.

If Lake Formation refuses some of the tags, deploy stops and names them, and keeps the others. Fix the cause and deploy again.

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

| Class | Permissions |
| :--- | :--- |
| `LakeFormationDataLakeSettings` | `GetDataLakeSettings`, `PutDataLakeSettings` |
| `LakeFormationRegisteredLocation` | `RegisterResource`, `DescribeResource`, `UpdateResource`, `DeregisterResource`, and `iam:PassRole` for the role |
| `LakeFormationPermissionGrant` | `GrantPermissions`, `ListPermissions`, `RevokePermissions` |
| `LakeFormationDataCellsFilter` | `CreateDataCellsFilter`, `GetDataCellsFilter`, `UpdateDataCellsFilter`, `DeleteDataCellsFilter` |
| `LakeFormationLFTag` | `CreateLFTag`, `GetLFTag`, `UpdateLFTag`, `DeleteLFTag` |
| `LakeFormationLFTagAssignment` | `AddLFTagsToResource`, `GetResourceLFTags`, `RemoveLFTagsFromResource` |
| `LakeFormationLFTagExpression` | `CreateLFTagExpression`, `GetLFTagExpression`, `UpdateLFTagExpression`, `DeleteLFTagExpression` |
| `LakeFormationRLSPolicy` | `CreateRLSPolicy`, `GetRLSPolicy`, `UpdateRLSPolicy`, `DeleteRLSPolicy` |
| `LakeFormationIdentityCenterConfiguration` | `CreateLakeFormationIdentityCenterConfiguration`, and the same with `Describe`, `Update` and `Delete` |

Lake Formation also checks its own permissions. To grant a permission, the role that deploys must be a data lake administrator or have the permission with the grant option. To assign an LF-Tag, it needs `ASSOCIATE` on the tag, and must own the resource or have permissions on it with the grant option. A tag expression needs `Grant with LF-Tags` on its tags. A row-level security policy needs `CREATE_RLS_POLICY` on the catalog, unless you deploy as a data lake administrator. The Identity Center configuration also needs permission to set up the application in IAM Identity Center, and to create a share in AWS RAM.
