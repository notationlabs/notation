# AWS CodeConnections

CodeConnections links AWS to Git providers such as GitHub. This resource makes CloudFormation update a stack when a branch changes, which AWS calls Git sync.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodeConnectionsSyncConfiguration`](#sync-configuration) | The branch and file that a CloudFormation stack follows | **Untested** |

CodeConnections is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codeconnections")
```

Import the class from the path of the service, `@notation/aws/resources/codeconnections`.

Notation doesn't manage connections or repository links. Create them outside Notation first.

## Sync configuration

```ts [infra/sync.ts]
import { CodeConnectionsSyncConfiguration } from "@notation/aws/resources/codeconnections";

export const network = new CodeConnectionsSyncConfiguration("sync:network", {
  config: {
    SyncType: "CFN_STACK_SYNC",
    ResourceName: "shop-network",
    RepositoryLinkId: "6053346f-8a33-4edb-9397-10394b695173",
    Branch: "main",
    ConfigFile: "deployments/network.yaml",
    RoleArn: "arn:aws:iam::123456789012:role/git-sync",
    PublishDeploymentStatus: "ENABLED",
    TriggerResourceUpdateOn: "FILE_CHANGE",
    PullRequestComment: "DISABLED",
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `SyncType` | `"CFN_STACK_SYNC"`. Can't change |
| `ResourceName` | The name of the CloudFormation stack. Can't change |
| `RepositoryLinkId` | The ID of the link to the repository |
| `Branch`, `ConfigFile` | The branch, and the path of the deployment file in it |
| `RoleArn` | The role that CloudFormation uses to update the stack |
| `PublishDeploymentStatus` | `"ENABLED"` shows the status of a deployment at the Git provider. Otherwise `"DISABLED"` |
| `TriggerResourceUpdateOn` | `"FILE_CHANGE"` updates the stack only when its files change, and `"ANY_CHANGE"` after every commit |
| `PullRequestComment` | `"ENABLED"` or `"DISABLED"` |

All of them are required. AWS doesn't document what it does with a setting that an update leaves out.

A stack can have only one sync configuration of a type, and deploy fails if it already exists. After a delete, the stack stays as it is and no longer follows the branch.

Deploy needs these permissions of `codeconnections`: `CreateSyncConfiguration`, `GetSyncConfiguration`, `UpdateSyncConfiguration`, `DeleteSyncConfiguration`, and `PassRepository` for the repository link. It also needs `iam:PassRole` for the role. AWS can ask for the same permissions of `codestar-connections`, the old name of the service.
