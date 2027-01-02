# AWS IoT SiteWise

AWS IoT SiteWise collects the data of industrial equipment. An asset stands for one piece of equipment, a gateway collects its data on site, and a computation model finds unusual values. Projects, dashboards and access policies belong to the web portals of SiteWise Monitor.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                                        | Status       |
| :-------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`IoTSiteWiseAsset`](#asset)                        | A piece of equipment, made from an asset model | **Untested** |
| [`IoTSiteWiseAssetAssociation`](#asset-association) | A link between a parent and a child asset      | **Untested** |
| [`IoTSiteWiseGateway`](#gateway)                    | A SiteWise Edge gateway                        | **Untested** |
| [`IoTSiteWiseComputationModel`](#computation-model) | A model that detects anomalies                 | **Untested** |
| [`IoTSiteWiseProject`](#project-and-dashboard)      | A group of dashboards in a portal              | **Untested** |
| [`IoTSiteWiseDashboard`](#project-and-dashboard)    | A page with charts                             | **Untested** |
| [`IoTSiteWiseApplication`](#application)            | The web application of a workspace             | **Untested** |
| [`IoTSiteWiseAccessPolicy`](#access-policy)         | Who can use a portal or project                | **Untested** |

AWS IoT SiteWise is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iotsitewise")
```

Import the classes from the path of the service, `@notation/aws/resources/iotsitewise`.

Notation has no resource for asset models, portals, workspaces, datasets, pipelines or tasks. Create them outside Notation and pass their IDs. An update of an asset model can delete the data of a property, and deploy couldn't protect you from that.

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

## Gateway

This registers a gateway that runs on an AWS IoT Greengrass core device:

```ts [infra/factory.ts]
import { IoTSiteWiseGateway } from "@notation/aws/resources/iotsitewise";

export const hallGateway = new IoTSiteWiseGateway("hall-2-gateway", {
  config: {
    GatewayName: "hall-2",
    GatewayPlatform: {
      greengrassV2: {
        coreDeviceThingName: "hall-2-core",
        coreDeviceOperatingSystem: "LINUX_AMD64",
      },
    },
    GatewayVersion: "3",
  },
});
```

**Deploy only registers the gateway.** Install its software on the device yourself. Deploy doesn't manage the data sources of the gateway either.

`GatewayPlatform` takes one of `greengrassV2`, `siemensIE` and `greengrass`. `GatewayVersion` is `"2"` if you leave it out, and version 3 needs `coreDeviceOperatingSystem`. Only `GatewayName` and `Tags` can change. The name must be unique.

Destroying a gateway leaves some files on the device.

## Computation model

A computation model learns the normal values of some properties, and detects anomalies:

```ts [infra/factory.ts]
import { IoTSiteWiseComputationModel } from "@notation/aws/resources/iotsitewise";

const pumpModelId = "11111111-2222-3333-4444-555555555555";

export const pumpAnomalies = new IoTSiteWiseComputationModel("pump-anomalies", {
  config: {
    ComputationModelName: "Pump anomalies",
    ComputationModelConfiguration: {
      anomalyDetection: {
        inputProperties: "${temperature}",
        resultProperty: "${result}",
      },
    },
    ComputationModelDataBinding: {
      temperature: {
        assetModelProperty: {
          assetModelId: pumpModelId,
          propertyId: "44444444-5555-6666-7777-888888888888",
        },
      },
      result: {
        assetModelProperty: {
          assetModelId: pumpModelId,
          propertyId: "55555555-6666-7777-8888-999999999999",
        },
      },
    },
  },
});
```

Each name in the configuration, such as `${temperature}`, has an entry in `ComputationModelDataBinding`. **An entry is a single `assetModelProperty` or `assetProperty`.** AWS also takes a list of them, but Notation can't send one, so a model here has only one input property.

Deploy doesn't train the model. Everything can change, but deploy refuses to remove `ComputationModelDescription` after you set it. **You can't get a trained model back after you destroy it.**

## Project and dashboard

A project belongs to a portal of SiteWise Monitor, which you create outside Notation. Its dashboards show the data of your assets:

```ts [infra/monitor.ts]
import {
  IoTSiteWiseDashboard,
  IoTSiteWiseProject,
} from "@notation/aws/resources/iotsitewise";

export const hall = new IoTSiteWiseProject("hall-2", {
  config: {
    PortalId: "66666666-7777-8888-9999-000000000000",
    ProjectName: "Hall 2",
  },
});

export const pumps = new IoTSiteWiseDashboard("hall-2-pumps", {
  config: {
    ProjectId: hall.outputRef("ProjectId"),
    DashboardName: "Pumps",
    DashboardDefinition: JSON.stringify({ widgets: [] }),
  },
});
```

`DashboardDefinition` is JSON as a string. Its format depends on the type of the portal. Deploy overwrites changes that someone makes in the portal. If AWS returns the JSON in another form, each deploy plans an update.

`PortalId` and `ProjectId` can't change. Deploy refuses to remove `ProjectDescription` or `DashboardDescription` after you set it.

**You can't get a dashboard back after you destroy it.** AWS deletes a project only after all its dashboards, also the ones that someone made in the portal.

SiteWise Monitor has been closed to new customers since 7 November 2025.

## Application

An application gives the users of IAM Identity Center access to a workspace:

```ts [infra/factory.ts]
import { IoTSiteWiseApplication } from "@notation/aws/resources/iotsitewise";

export const workspaceApp = new IoTSiteWiseApplication("workspace-app", {
  config: {
    WorkspaceName: "leeds",
    ApplicationName: "Leeds factory",
    IdcInstanceArn: "arn:aws:sso:::instance/ssoins-1234567890abcdef",
  },
});
```

The Identity Center instance must be in the same account and region. A workspace can have one application. Only `Tags` can change, and deploy doesn't notice if the name or description differs from your code. The output `DnsSubdomain` is the subdomain of the application.

**Users get `AccessDenied` until you create two IAM roles**, because the API doesn't create them. Their path is `/service-role/`, and their names are `SD-Application-Role-<ApplicationId>` and `SD-DataCuration-Role-<ApplicationId>`.

## Access policy

```ts [infra/monitor.ts]
import { IoTSiteWiseAccessPolicy } from "@notation/aws/resources/iotsitewise";

export const operators = new IoTSiteWiseAccessPolicy("operators", {
  config: {
    AccessPolicyIdentity: {
      iamRole: { arn: "arn:aws:iam::111122223333:role/operators" },
    },
    AccessPolicyResource: {
      project: { id: hall.outputRef("ProjectId") },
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
| Gateway           | `CreateGateway`, `DescribeGateway`, `UpdateGateway`, `DeleteGateway`, and `iam:PassRole` for some gateways |
| Computation model | `CreateComputationModel`, `DescribeComputationModel`, `UpdateComputationModel`, `DeleteComputationModel` |
| Project           | `CreateProject`, `DescribeProject`, `UpdateProject`, `DeleteProject`                     |
| Dashboard         | `CreateDashboard`, `DescribeDashboard`, `UpdateDashboard`, `DeleteDashboard`             |
| Application       | `CreateApplication`, `DescribeApplication`, `DeleteApplication`                          |
| Access policy     | `CreateAccessPolicy`, `DescribeAccessPolicy`, `UpdateAccessPolicy`, `DeleteAccessPolicy` |
