# AWS IoT TwinMaker

AWS IoT TwinMaker builds digital twins, which are models of real places and machines with their live data. Notation manages workspaces, their 3D scenes, and the sync with IoT SiteWise.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without a production twin first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                 | Manages                                             | Status       |
| :------------------------------------ | :-------------------------------------------------- | :----------- |
| [`IoTTwinMakerWorkspace`](#workspace) | The container of a digital twin                     | **Untested** |
| [`IoTTwinMakerScene`](#scene)         | A 3D view of the twin                               | **Untested** |
| [`IoTTwinMakerSyncJob`](#sync-job)    | A copy of the assets of IoT SiteWise in a workspace | **Untested** |

IoT TwinMaker is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iottwinmaker")
```

Import the classes from the path of the service, `@notation/aws/resources/iottwinmaker`.

Notation doesn't manage component types or entities. IDs are fixed. Before a create, deploy checks that the ID is free, and it refuses to take over an existing resource.

## Workspace

A workspace needs an S3 bucket of its own, and a role that IoT TwinMaker can assume:

```ts [infra/twin.ts]
import { IoTTwinMakerWorkspace } from "@notation/aws/resources/iottwinmaker";

export const factory = new IoTTwinMakerWorkspace("factory", {
  config: {
    WorkspaceId: "factory",
    S3Location: "arn:aws:s3:::shop-factory-twin",
    Role: "arn:aws:iam::123456789012:role/factory-twin",
  },
});
```

Let the role read the bucket and write to it. It also needs `s3:DeleteObject` on the objects of the bucket whose names start with `DO_NOT_DELETE_WORKSPACE_`.

**Treat a destroy as the loss of the whole twin.** AWS doesn't document what happens to entities, component types and scenes that are still in the workspace. It refuses to delete a workspace that has a sync job. Files in the bucket stay, except the file that marks the bucket as used.

Don't use the ID `IoTSiteWiseDefaultWorkspace`, because AWS can't delete that workspace.

## Scene

A scene shows the twin in 3D. Its content is a JSON file in S3, which you write outside this resource:

```ts [infra/twin.ts]
import { IoTTwinMakerScene } from "@notation/aws/resources/iottwinmaker";

export const hall = new IoTTwinMakerScene("factory:hall", {
  config: {
    WorkspaceId: factory.outputRef("WorkspaceId"),
    SceneId: "hall",
    ContentLocation: "s3://shop-factory-twin/hall.json",
  },
});
```

Deploy doesn't see changes inside the file. A delete removes the scene and leaves the file.

## Sync job

A sync job copies the asset models and assets of IoT SiteWise into a workspace, and keeps them up to date:

```ts [infra/twin.ts]
import { IoTTwinMakerSyncJob } from "@notation/aws/resources/iottwinmaker";

export const assets = new IoTTwinMakerSyncJob("factory:assets", {
  config: {
    WorkspaceId: factory.outputRef("WorkspaceId"),
    SyncSource: "SITEWISE",
    SyncRole: "arn:aws:iam::123456789012:role/factory-sync",
  },
});
```

**Destroying the job deletes everything that it synced into the workspace**, including components that you added to synced entities. The assets in IoT SiteWise stay. If AWS can't delete a synced resource, the job stays in the state `DELETING`.

Deploy waits until the first sync is done, which can take a long time. Only one workspace of the account can sync at a time. Only `Tags` can change.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `IoTTwinMakerWorkspace`

| Parameter     | Description                                              |
| :------------ | :------------------------------------------------------- |
| `WorkspaceId` | Required, fixed                                          |
| `S3Location`  | Required. The ARN of the bucket                          |
| `Role`        | Required. The ARN of the role that IoT TwinMaker assumes |
| `Description` | Up to 2048 characters                                    |
| `Tags`        | The tags, as an object with a value for each key         |

The output is `Arn`. Deploy needs the permissions `CreateWorkspace`, `GetWorkspace`, `UpdateWorkspace`, `DeleteWorkspace`, `ListTagsForResource`, `TagResource` and `UntagResource` of `iottwinmaker`, and `iam:PassRole` for the role.

### `IoTTwinMakerScene`

| Parameter         | Description                                                                      |
| :---------------- | :------------------------------------------------------------------------------- |
| `WorkspaceId`     | Required, fixed                                                                  |
| `SceneId`         | Required, fixed                                                                  |
| `ContentLocation` | Required. The `s3://` address of the JSON file                                   |
| `Description`     | Up to 2048 characters                                                            |
| `Capabilities`    | Features that the scene needs, as a list of names. Once set, it can't be removed |
| `SceneMetadata`   | Up to 50 values. Once set, it can't be removed                                   |
| `Tags`            | The tags, as an object with a value for each key                                 |

Deploy needs the permissions `CreateScene`, `GetScene`, `UpdateScene`, `DeleteScene`, `ListTagsForResource`, `TagResource` and `UntagResource` of `iottwinmaker`.

### `IoTTwinMakerSyncJob`

| Parameter     | Description                                                                              |
| :------------ | :--------------------------------------------------------------------------------------- |
| `WorkspaceId` | Required, fixed                                                                          |
| `SyncSource`  | Required, fixed. Only `"SITEWISE"`                                                       |
| `SyncRole`    | Required, fixed. The ARN of the role that reads IoT SiteWise and writes to the workspace |
| `Tags`        | The tags, as an object with a value for each key                                         |

Deploy needs the permissions `CreateSyncJob`, `GetSyncJob`, `DeleteSyncJob`, `ListTagsForResource`, `TagResource` and `UntagResource` of `iottwinmaker`, and `iam:PassRole` for the role. The first sync job of an account also creates the service-linked role `AWSServiceRoleForIoTTwinMaker`.
