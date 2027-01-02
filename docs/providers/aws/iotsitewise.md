# AWS IoT SiteWise

AWS IoT SiteWise collects the data of industrial equipment. An asset stands for one piece of equipment, and an access policy lets someone use a SiteWise Monitor portal or project.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                                        | Status       |
| :-------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`IoTSiteWiseAsset`](#asset)                        | A piece of equipment, made from an asset model | **Untested** |
| [`IoTSiteWiseAssetAssociation`](#asset-association) | A link between a parent and a child asset      | **Untested** |
| [`IoTSiteWiseAccessPolicy`](#access-policy)         | Who can use a portal or project                | **Untested** |

AWS IoT SiteWise is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iotsitewise")
```

Import the classes from the path of the service, `@notation/aws/resources/iotsitewise`.

Notation has no resource for asset models, portals, projects, workspaces, datasets, pipelines or tasks. Create them outside Notation and pass their IDs. An update of an asset model can delete the data of a property, and deploy couldn't protect you from that.

`Tags` is an object with a value for each key, such as `{ site: "leeds" }`. Deploy removes a tag that isn't in your code.

## Asset

```ts [infra/factory.ts]
import { IoTSiteWiseAsset } from "@notation/aws/resources/iotsitewise";

export const pump = new IoTSiteWiseAsset("pump-1", {
  config: {
    AssetId: "01234567-89ab-cdef-0123-456789abcdef",
    AssetName: "Pump 1",
    AssetModelId: "11111111-2222-3333-4444-555555555555",
    AssetExternalId: "leeds-pump-1",
    AssetDescription: "Cooling pump in hall 2",
  },
});
```

**Destroying an asset deletes all its property data.** To keep a data stream, disassociate it from its property first. AWS refuses to delete an asset that still has a parent or children.

| Parameter          | Description                                                                                                            |
| :----------------- | :--------------------------------------------------------------------------------------------------------------------- |
| `AssetId`          | Required and fixed. A UUID that you choose. Deploy fails if it already exists                                          |
| `AssetName`        | Required. Deploy changes it in place                                                                                   |
| `AssetModelId`     | Required and fixed. The model must be active                                                                           |
| `AssetExternalId`  | Required. Your own ID for the asset. You can set it on an asset that has none, but AWS refuses to change it afterwards |
| `AssetDescription` | Required. Deploy changes it in place                                                                                   |
| `Tags`             | Optional. Deploy changes them in place                                                                                 |

AWS treats `AssetExternalId` and `AssetDescription` as optional. They are required here, because it doesn't say what an update does when it leaves them out. Deploy doesn't manage the values, aliases and notifications of the properties.

## Asset association

An association makes one asset the child of another, such as a pump in a hall. The asset model of the parent needs a hierarchy for it:

```ts [infra/factory.ts]
import { IoTSiteWiseAssetAssociation } from "@notation/aws/resources/iotsitewise";

export const pumpInHall = new IoTSiteWiseAssetAssociation("hall-2-pump-1", {
  config: {
    AssetId: "22222222-3333-4444-5555-666666666666",
    HierarchyId: "33333333-4444-5555-6666-777777777777",
    ChildAssetId: pump.outputRef("AssetId"),
  },
});
```

Every parameter is fixed. `ChildAssetId` must be the UUID of the asset, because AWS doesn't return an external ID here. Both assets must be active.

Deploy refuses an association that already exists. Destroying it keeps both assets and their data. With `outputRef`, deploy removes the association before it deletes the asset.

## Access policy

```ts [infra/monitor.ts]
import { IoTSiteWiseAccessPolicy } from "@notation/aws/resources/iotsitewise";

export const operators = new IoTSiteWiseAccessPolicy("operators", {
  config: {
    AccessPolicyIdentity: {
      iamRole: { arn: "arn:aws:iam::111122223333:role/operators" },
    },
    AccessPolicyResource: {
      project: { id: "11111111-2222-3333-4444-555555555555" },
    },
    AccessPolicyPermission: "VIEWER",
  },
});
```

`AccessPolicyIdentity` takes one of `user`, `iamUser` and `iamRole`. The type also has `group`, but AWS doesn't support it yet. `AccessPolicyResource` takes a `portal` or a `project`. `AccessPolicyPermission` is `"VIEWER"` or `"ADMINISTRATOR"`. Deploy changes them all in place.

**The identity loses its access when you destroy the policy.** SiteWise Monitor has been closed to new customers since 7 November 2025.

## Permissions

Deploy needs these actions of `iotsitewise` for the resources that you declare, and `TagResource`, `UntagResource` and `ListTagsForResource`:

| Resource          | Actions                                                                                  |
| :---------------- | :--------------------------------------------------------------------------------------- |
| Asset             | `CreateAsset`, `DescribeAsset`, `UpdateAsset`, `DeleteAsset`                             |
| Asset association | `AssociateAssets`, `ListAssociatedAssets`, `DisassociateAssets`                          |
| Access policy     | `CreateAccessPolicy`, `DescribeAccessPolicy`, `UpdateAccessPolicy`, `DeleteAccessPolicy` |
