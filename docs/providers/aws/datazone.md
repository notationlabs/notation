# Amazon DataZone

Amazon DataZone is a catalog in which the projects of a company publish, find and share data. SageMaker Unified Studio uses the same API. These resources describe catalog data, and control who can use it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DataZoneFormType`](#form-type) | The fields of a metadata form | **Untested** |
| [`DataZoneAssetType`](#asset-type) | The metadata forms that a kind of asset has | **Untested** |
| [`DataZoneGlossary`](#glossary) | A collection of business terms | **Untested** |
| [`DataZoneDesignation`](#designation) | A role that project members can have | **Untested** |
| [`DataZoneSubscriptionGrant`](#subscription-grant) | Access to a published listing | **Untested** |

DataZone is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-datazone")
```

Import the classes from the path of the service, `@notation/aws/resources/datazone`. Notation has no resources for domains, projects, environments and listings, so create them outside Notation and use their IDs in your code.

## Form type

A form type defines the fields of a metadata form in Smithy, AWS's language for data models:

```ts [infra/catalog.ts]
import { DataZoneFormType } from "@notation/aws/resources/datazone";

const DomainId = "dzd_4example7domain";
const OwningProjectId = "5example8project";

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

Notation doesn't manage the terms. `GlossaryName`, `Description` and `Status` can change, but `UsageRestrictions` and the project can't.

**DataZone refuses to delete an enabled glossary.** Before you destroy it, set `Status` to `"DISABLED"` and deploy. Also delete its terms, and remove it from the forms that use it. Destroy doesn't do this for you, because people might still use the glossary.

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
    EnvironmentId: "6example9environ",
    SubscriptionTargetId: "7example0target",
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

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `datazone:CreateGlossary`. For a glossary or a designation, it also needs the `Update` action.
