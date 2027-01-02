# Amazon DataZone

Amazon DataZone is a catalog in which the projects of a company publish, find and share data. SageMaker Unified Studio uses the same API. These resources describe catalog data, and control who can use it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DataZoneDomain`](#domain) | The top level, with its own users, catalog and data portal | **Untested** |
| [`DataZoneDomainUnit`](#domain-unit) | A part of a domain, such as a department | **Untested** |
| [`DataZoneProject`](#project) | A workspace for people, environments and assets | **Untested** |
| [`DataZoneProjectProfile`](#project-profile) | A template for projects | **Untested** |
| [`DataZoneEnvironmentBlueprint`](#environment-blueprint) | The CloudFormation template of environments | **Untested** |
| [`DataZoneEnvironmentProfile`](#environment-profile) | A blueprint with an account and a region | **Untested** |
| [`DataZoneEnvironment`](#environment) | The AWS resources that a project works with | **Untested** |
| [`DataZoneEnvironmentAction`](#environment-action) | A link to a tool in an environment | **Untested** |
| [`DataZoneDataSource`](#data-source) | An import of metadata from AWS Glue or Amazon Redshift | **Untested** |
| [`DataZoneSubscriptionTarget`](#subscription-target) | Where an environment gets access to data | **Untested** |
| [`DataZoneFormType`](#form-type) | The fields of a metadata form | **Untested** |
| [`DataZoneAssetType`](#asset-type) | The metadata forms that a kind of asset has | **Untested** |
| [`DataZoneGlossary`](#glossary) | A collection of business terms | **Untested** |
| [`DataZoneGlossaryTerm`](#glossary-term) | A business term in a glossary | **Untested** |
| [`DataZoneAsset`](#asset) | A catalog entry for a table, a report or other data | **Untested** |
| [`DataZoneAssetFilter`](#asset-filter) | The rows or columns that a subscriber can see | **Untested** |
| [`DataZoneDataProduct`](#data-product) | Assets that are published together | **Untested** |
| [`DataZoneRule`](#rule) | Forms or terms that a request must have | **Untested** |
| [`DataZoneDesignation`](#designation) | A role that project members can have | **Untested** |
| [`DataZoneSubscriptionGrant`](#subscription-grant) | Access to a published listing | **Untested** |

DataZone is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-datazone")
```

Import the classes from the path of the service, `@notation/aws/resources/datazone`. Notation has no resource for listings, memberships and connections, so create them outside Notation and use their IDs in your code.

These rules apply to all classes:

- **Some parameters can't be removed.** AWS often doesn't say how an update removes a value, so plan refuses to remove the parameter. Set it to another value instead. You can always remove `Description`, except from a data product.
- **If every plan shows a change that you didn't make, AWS has filled in a value**, such as the `id` of an environment in a project profile. Add this value to your code.
- **Don't put a secret in a form, a description or a URL**, because Notation stores them in its [state](../../core/state.md) as plain text. Values that can be a secret, such as the parameters of an environment, are refused.

## Domain

A domain contains everything else. This example makes a domain with its own users:

```ts [infra/catalog.ts]
import { DataZoneDomain } from "@notation/aws/resources/datazone";

export const domain = new DataZoneDomain("catalog:domain", {
  config: {
    DomainName: "Example data",
    DomainExecutionRole: "arn:aws:iam::123456789012:role/datazone-execution",
    SingleSignOn: { type: "DISABLED" },
  },
});

export const DomainId = domain.outputRef("DomainId");
```

Deploy waits until the domain is available. The outputs are `DomainId`, `Arn`, `RootDomainUnitId` and `PortalUrl`, the address of the data portal.

- `KmsKeyIdentifier` and `DomainVersion` can't change after the create. A domain of version `V2` is for SageMaker Unified Studio.
- AWS documents `DomainName` both as fixed and as a value that can change, so an update of the name can fail.
- Notation doesn't manage the tags of a domain. Add them outside Notation.

**Destroy deletes the catalog, users and settings of the domain.** Deploy never asks DataZone to delete the projects in it too, so DataZone refuses the delete while the domain has some. IAM roles, S3 buckets and Glue databases that DataZone helped to create stay in your account.

## Domain unit

A domain unit is a part of a domain, in which its owners decide who can do what. Each domain has a root unit, which is the parent of the first ones:

```ts [infra/catalog.ts]
import { DataZoneDomainUnit } from "@notation/aws/resources/datazone";

export const sales = new DataZoneDomainUnit("catalog:sales-unit", {
  config: {
    DomainId,
    ParentDomainUnitId: domain
      .outputRef("RootDomainUnitId")
      .map((value) => value!),
    DomainUnitName: "Sales",
  },
});
```

The type of `RootDomainUnitId` allows `undefined`, which the `.map()` removes. `DomainUnitName` and `Description` can change. Notation doesn't manage the owners of a unit.

## Project

```ts [infra/catalog.ts]
import { DataZoneProject } from "@notation/aws/resources/datazone";

export const reports = new DataZoneProject("catalog:reports", {
  config: {
    DomainId,
    DomainUnitId: sales.outputRef("DomainUnitId"),
    ProjectName: "Sales reports",
  },
});

export const OwningProjectId = reports.outputRef("ProjectId");
```

`ProjectProfileId`, `ProjectCategory`, `ProjectExecutionRole` and `MembershipAssignments` can't change after the create. `MembershipAssignments` only sets the first members, so manage later ones in the data portal.

- A project with a profile can also create environments. Deploy doesn't wait for them, so check them in the data portal.
- `UserParameters` can't have `environmentParameters`, because their values can be secrets that the state would store as plain text.
- Deploy can't see whether someone else changed `ResourceTags`.

**Destroy deletes the members and the catalog inventory of the project.** Delete its environments first. Glue databases and Athena workgroups of the project can stay in your account.

## Project profile

A project profile is a template in SageMaker Unified Studio. It lists the environments that a new project gets:

```ts [infra/catalog.ts]
import { DataZoneProjectProfile } from "@notation/aws/resources/datazone";

export const analytics = new DataZoneProjectProfile("catalog:analytics", {
  config: {
    DomainId,
    ProjectProfileName: "Analytics",
    Status: "ENABLED",
    EnvironmentConfigurations: [
      {
        name: "Lakehouse",
        environmentBlueprintId: "4example2blueprt",
        deploymentMode: "ON_CREATE",
        awsAccount: { awsAccountId: "123456789012" },
        awsRegion: { regionName: "eu-west-1" },
      },
    ],
  },
});
```

Everything except `DomainId` can change. The `configurationParameters` of an environment can't have `parameterOverrides` or `resolvedParameters`, because their values can be secrets. Use `ssmPath` to read the parameters from Systems Manager instead. **If you set overrides outside Notation, the next update of the profile might remove them.**

## Environment blueprint

An environment blueprint says which CloudFormation template makes an environment:

```ts [infra/catalog.ts]
import { DataZoneEnvironmentBlueprint } from "@notation/aws/resources/datazone";

export const warehouse = new DataZoneEnvironmentBlueprint("catalog:warehouse", {
  config: {
    DomainId,
    EnvironmentBlueprintName: "Warehouse",
    ProvisioningProperties: {
      cloudFormation: {
        templateUrl: "https://example-templates.s3.amazonaws.com/warehouse.yaml",
      },
    },
    UserParameters: [
      { keyName: "workgroup", fieldType: "String", isOptional: true },
    ],
  },
});
```

`EnvironmentBlueprintName` can't change. A parameter in `UserParameters` can't have `defaultValue`, which could be a secret, so put defaults into the template. Don't use a presigned `templateUrl`, because it contains a token. Delete the profiles that use the blueprint before you destroy it.

## Environment profile

An environment profile says in which account and region a project can create environments from a blueprint:

```ts [infra/catalog.ts]
import { DataZoneEnvironmentProfile } from "@notation/aws/resources/datazone";

export const europe = new DataZoneEnvironmentProfile("catalog:europe", {
  config: {
    DomainId,
    ProjectId: OwningProjectId,
    EnvironmentBlueprintId: warehouse.outputRef("EnvironmentBlueprintId"),
    EnvironmentProfileName: "Warehouse in Europe",
    AwsAccountId: "123456789012",
    AwsAccountRegion: "eu-west-1",
  },
});
```

The name, the description, the account and the region can change. The resource has no `UserParameters`, because their values can be secrets. Set them outside Notation if the blueprint needs them. Check them after deploy updates the profile, because the update might remove them.

## Environment

An environment holds the AWS resources that a project works with, such as a database:

```ts [infra/catalog.ts]
import { DataZoneEnvironment } from "@notation/aws/resources/datazone";

export const production = new DataZoneEnvironment("catalog:production", {
  config: {
    DomainId,
    ProjectId: OwningProjectId,
    EnvironmentProfileId: europe.outputRef("EnvironmentProfileId"),
    EnvironmentName: "production",
  },
});

export const EnvironmentId = production.outputRef("EnvironmentId");
```

Deploy waits until the environment is active, and fails if DataZone can't create it. Only `EnvironmentName`, `Description`, `GlossaryTerms` and `EnvironmentConfigurationName` can change.

The resource has no `UserParameters`, because their values can be secrets. An environment whose blueprint requires parameters needs them from its profile, or has to be created outside Notation. If you set parameters on the environment outside Notation, check them after deploy updates it, because the update might remove them. Notation doesn't move an environment to a newer version of its blueprint either.

**Destroy deletes the AWS resources of the environment, with their data.** Delete its data sources and subscription targets first.

## Environment action

An environment action is a link to a tool, which the data portal shows in the environment:

```ts [infra/catalog.ts]
import { DataZoneEnvironmentAction } from "@notation/aws/resources/datazone";

export const athena = new DataZoneEnvironmentAction("catalog:athena", {
  config: {
    DomainId,
    EnvironmentId,
    EnvironmentActionName: "Open Athena",
    Parameters: {
      awsConsoleLink: { uri: "https://console.aws.amazon.com/athena/home" },
    },
  },
});
```

The name, the description and the link can change.

## Data source

A data source imports the metadata of tables into the inventory of a project, on demand or on a schedule:

```ts [infra/catalog.ts]
import { DataZoneDataSource } from "@notation/aws/resources/datazone";

export const orders = new DataZoneDataSource("catalog:orders", {
  config: {
    DomainId,
    ProjectId: OwningProjectId,
    EnvironmentId,
    DataSourceName: "Orders",
    Type: "GLUE",
    Configuration: {
      glueRunConfiguration: {
        relationalFilterConfigurations: [{ databaseName: "orders" }],
      },
    },
    Schedule: { schedule: "cron(0 6 * * ? *)", timezone: "UTC" },
    PublishOnImport: false,
  },
});
```

`ProjectId`, `EnvironmentId`, `ConnectionId` and `Type` can't change. `Configuration` can't have `sageMakerRunConfiguration`, because its shape isn't documented. Deploy can't see whether someone else changed `AssetFormsInput`.

Destroy deletes the run history of the data source, and waits until the data source is gone. Remove the access that it has granted first.

## Subscription target

A subscription target says where an environment gets access to the data that its project subscribes to, and which role gives the access:

```ts [infra/catalog.ts]
import { DataZoneSubscriptionTarget } from "@notation/aws/resources/datazone";

export const lake = new DataZoneSubscriptionTarget("catalog:lake", {
  config: {
    DomainId,
    EnvironmentId,
    SubscriptionTargetName: "Lake",
    Type: "GlueSubscriptionTargetType",
    AuthorizedPrincipals: ["arn:aws:iam::123456789012:role/sales-readers"],
    ManageAccessRole: "arn:aws:iam::123456789012:role/datazone-access",
    ApplicableAssetTypes: ["GlueTableAssetType"],
    SubscriptionTargetConfig: [
      {
        formName: "GlueSubscriptionTargetConfigForm",
        content: JSON.stringify({ databaseName: "sales_subscriptions" }),
      },
    ],
  },
});
```

Only `EnvironmentId` and `Type` are fixed. Name a secret in `content` by its ARN, and never put its value there.

## Form type

A form type defines the fields of a metadata form in Smithy, AWS's language for data models:

```ts [infra/catalog.ts]
import { DataZoneFormType } from "@notation/aws/resources/datazone";

export const ownership = new DataZoneFormType("catalog:ownership", {
  config: {
    DomainId,
    OwningProjectId,
    FormTypeName: "Ownership",
    Model: { smithy: "structure Ownership { team: String }" },
    Status: "ENABLED",
  },
});
```

No field can change after the create. To change the fields of a form, declare another form type with another name.

Before you destroy a form type, disable it in the data portal, and remove it from the assets and asset types that use it.

## Asset type

An asset type says which forms an asset of this type has. The keys of `FormsInput` are names that you choose:

```ts [infra/catalog.ts]
import { DataZoneAssetType } from "@notation/aws/resources/datazone";

export const report = new DataZoneAssetType("catalog:report", {
  config: {
    DomainId,
    OwningProjectId,
    AssetTypeName: "SalesReport",
    FormsInput: {
      ownership: {
        typeIdentifier: ownership.outputRef("FormTypeName"),
        typeRevision: ownership.outputRef("Revision").map((value) => value!),
        required: true,
      },
    },
  },
});
```

The type of `Revision` allows `undefined`, which the `.map()` removes. Use `{}` for an asset type without forms of its own.

No field can change after the create. Before you destroy an asset type, make sure that no asset uses it.

## Glossary

A glossary holds the business terms that people attach to assets:

```ts [infra/catalog.ts]
import { DataZoneGlossary } from "@notation/aws/resources/datazone";

export const terms = new DataZoneGlossary("catalog:terms", {
  config: {
    DomainId,
    OwningProjectId,
    GlossaryName: "Sales terms",
    Description: "Words that the sales team uses",
    Status: "ENABLED",
  },
});
```

`GlossaryName`, `Description` and `Status` can change, but `UsageRestrictions` and the project can't.

**DataZone refuses to delete an enabled glossary.** Before you destroy it, set `Status` to `"DISABLED"` and deploy. Also delete its terms, and remove it from the forms that use it. Destroy doesn't do this for you, because people might still use the glossary.

## Glossary term

```ts [infra/catalog.ts]
import { DataZoneGlossaryTerm } from "@notation/aws/resources/datazone";

export const revenue = new DataZoneGlossaryTerm("catalog:revenue", {
  config: {
    DomainId,
    GlossaryId: terms.outputRef("GlossaryId"),
    GlossaryTermName: "Revenue",
    ShortDescription: "Income from sales, without tax",
    Status: "ENABLED",
  },
});
```

A name must be unique in its glossary. Only `GlossaryId` is fixed.

`TermRelations` connects terms with `isA` and `classifies`. **DataZone also adds the opposite relation to the other term.** Declare a relation on one of the two terms only, and leave out `TermRelations` on the other. Otherwise, each deploy can find a change.

Before you destroy a term, remove it from assets and from related terms.

## Asset

An asset is the catalog entry of some data. Use an asset for data that a [data source](#data-source) can't import:

```ts [infra/catalog.ts]
import { DataZoneAsset } from "@notation/aws/resources/datazone";

export const quarterly = new DataZoneAsset("catalog:quarterly", {
  config: {
    DomainId,
    OwningProjectId,
    AssetName: "Quarterly sales",
    TypeIdentifier: report.outputRef("AssetTypeName"),
    FormsInput: [
      {
        formName: "ownership",
        typeIdentifier: ownership.outputRef("FormTypeName"),
        content: JSON.stringify({ team: "Sales" }),
      },
    ],
    GlossaryTerms: [revenue.outputRef("GlossaryTermId")],
  },
});
```

`FormsInput` needs every form that the asset type requires. Each change makes a new revision of the asset. Subscribers don't see the revision until you publish it in the data portal.

- **A new `OwningProjectId` transfers the asset to that project, with its listing, subscriptions and grants.** Deploy waits for the transfer.
- `ExternalIdentifier` and `TypeIdentifier` can't change.
- Deploy can't see whether someone else changed `FormsInput` or `PredictionConfiguration`.
- Notation doesn't manage the terms of a restricted glossary on an asset.

**Destroy deletes the metadata and all revisions of the asset.** The data itself stays. Remove the subscriptions and the listing first.

## Asset filter

An asset filter limits a subscription to some rows or columns of an asset:

```ts [infra/catalog.ts]
import { DataZoneAssetFilter } from "@notation/aws/resources/datazone";

export const german = new DataZoneAssetFilter("catalog:german", {
  config: {
    DomainId,
    AssetId: quarterly.outputRef("AssetId"),
    AssetFilterName: "Germany",
    Configuration: {
      rowConfiguration: {
        rowFilter: {
          expression: { equalTo: { columnName: "country", value: "DE" } },
        },
      },
    },
  },
});
```

`Configuration` has either `rowConfiguration` or `columnConfiguration`. A row filter has one `expression`. It can't have `and` or `or`, because their shape isn't documented.

DataZone can accept a filter and then mark it as invalid, for example if the column doesn't exist. Deploy doesn't notice this, so check the filter in the data portal before you use it.

## Data product

A data product groups assets, so that people can subscribe to all of them at once:

```ts [infra/catalog.ts]
import { DataZoneDataProduct } from "@notation/aws/resources/datazone";

export const salesData = new DataZoneDataProduct("catalog:sales-data", {
  config: {
    DomainId,
    OwningProjectId,
    DataProductName: "Sales data",
    Description: "Everything about sales",
    Items: [{ itemType: "ASSET", identifier: quarterly.outputRef("AssetId") }],
  },
});
```

Each change makes a new revision, which you publish in the data portal. `OwningProjectId` can't change, and deploy can't see whether someone else changed `FormsInput`.

**Destroy deletes the metadata and all revisions of the product.** Its assets stay in the inventory, but an asset that was published only through the product disappears from the catalog.

## Rule

A rule says which metadata forms or glossary terms a publication or a subscription request must have:

```ts [infra/catalog.ts]
import { DataZoneRule } from "@notation/aws/resources/datazone";

export const needsOwner = new DataZoneRule("catalog:needs-owner", {
  config: {
    DomainId,
    RuleName: "Assets need an owner",
    Action: "CREATE_LISTING_CHANGE_SET",
    Target: {
      domainUnitTarget: {
        domainUnitId: sales.outputRef("DomainUnitId"),
        includeChildDomainUnits: true,
      },
    },
    Scope: {
      assetType: { selectionMode: "ALL" },
      project: { selectionMode: "ALL" },
    },
    Detail: {
      metadataFormEnforcementDetail: {
        requiredMetadataForms: [
          {
            typeIdentifier: ownership.outputRef("FormTypeName"),
            typeRevision: ownership.outputRef("Revision").map((value) => value!),
          },
        ],
      },
    },
  },
});
```

`RuleName`, `Scope`, `Detail` and `Description` can change, but `Action` and `Target` can't. AWS doesn't say whether an update keeps `includeChildDomainUnits`, so check after an update whether the rule still applies to the child units.

## Designation

A designation is a project role in SageMaker Unified Studio. Its policy is written in Cedar and says what the members with this role can do:

```ts [infra/catalog.ts]
import { readFileSync } from "node:fs";
import { DataZoneDesignation } from "@notation/aws/resources/datazone";

export const reviewer = new DataZoneDesignation("catalog:reviewer", {
  config: {
    DomainId,
    DesignationName: "Reviewer",
    Description: "Can review reports",
    Policy: readFileSync("infra/reviewer.cedar", "utf8"),
  },
});
```

**A designation is protected against deletion unless you set `DeletionProtection` to `false`.** Deploy that change before you destroy the designation.

## Subscription grant

A subscription grant gives a project or a person access to a listing, which is an asset that someone published:

```ts [infra/catalog.ts]
import { DataZoneSubscriptionGrant } from "@notation/aws/resources/datazone";

export const salesAccess = new DataZoneSubscriptionGrant("catalog:sales", {
  config: {
    DomainId,
    EnvironmentId,
    SubscriptionTargetId: lake.outputRef("SubscriptionTargetId"),
    GrantedEntity: {
      listing: { identifier: "8example1listing", revision: "1" },
    },
  },
});
```

Deploy waits until DataZone has given the access, and fails if it can't. No field can change after the create.

**Destroy asks DataZone to take the access away, but doesn't wait for it.** DataZone can fail to do so later, so check in the data portal that the access is gone.

Notation has no resource for a subscription request, because a person has to accept or reject it. It has none for a notebook either, because the parameters of a notebook can hold secrets and Notation would store them in its state.

## Permissions

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `datazone:CreateGlossary`. To change a resource, it also needs the `Update` action, with these exceptions:

- An asset needs `datazone:CreateAssetRevision` and `datazone:UpdateAssetOwner`.
- A data product needs `datazone:CreateDataProductRevision`.
- A form type, an asset type and a subscription grant can't change.

Deploy also needs `iam:PassRole` for the roles that you set on a domain, a project, a data source or a subscription target.
