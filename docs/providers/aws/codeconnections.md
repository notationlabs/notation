# AWS CodeConnections

CodeConnections links AWS to Git providers such as GitHub. These resources describe a Git server of your own, link a repository, and make CloudFormation update a stack when a branch changes, which AWS calls Git sync.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodeConnectionsHost`](#host) | The address and network of your own Git server | **Untested** |
| [`CodeConnectionsRepositoryLink`](#repository-link) | The link between a connection and a repository | **Untested** |
| [`CodeConnectionsSyncConfiguration`](#sync-configuration) | The branch and file that a CloudFormation stack follows | **Untested** |

CodeConnections is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codeconnections")
```

Import the classes from the path of the service, `@notation/aws/resources/codeconnections`.

Notation doesn't manage connections, which hold your permission for AWS to use the Git provider. Create one in the AWS console, where you also confirm it.

`Tags` of a host or a repository link is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Host

A host tells AWS how to reach GitHub Enterprise Server or a GitLab server that you run yourself. You don't need one for github.com or gitlab.com.

```ts [infra/git.ts]
import { CodeConnectionsHost } from "@notation/aws/resources/codeconnections";

export const github = new CodeConnectionsHost("git:github", {
  config: {
    Name: "shop-github",
    ProviderType: "GitHubEnterpriseServer",
    ProviderEndpoint: "https://github.shop.example.com",
    VpcConfiguration: {
      VpcId: "vpc-0123456789abcdef0",
      SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
      SecurityGroupIds: ["sg-0123456789abcdef0"],
    },
  },
});
```

**A new host doesn't work yet.** Deploy waits until AWS has set up the network. Then open the host in the Developer Tools console and choose **Set up host** to register it with the Git server.

`VpcConfiguration` is only for a server in a VPC. Its `TlsCertificate` is the public certificate of a private certificate authority, so never put a private key there. Deploy can change `ProviderEndpoint` and `VpcConfiguration`, but refuses to remove `VpcConfiguration`. `Name` and `ProviderType` can't change.

Delete every connection of the host before you destroy it.

## Repository link

```ts [infra/git.ts]
import { CodeConnectionsRepositoryLink } from "@notation/aws/resources/codeconnections";

export const infrastructure = new CodeConnectionsRepositoryLink(
  "git:infrastructure",
  {
    config: {
      ConnectionArn:
        "arn:aws:codeconnections:eu-west-1:123456789012:connection/a1b2c3d4-5678-90ab-cdef-111111111111",
      OwnerId: "shop",
      RepositoryName: "infrastructure",
    },
  },
);
```

The repository must exist. Deploy fails if it is already linked. `OwnerId` and `RepositoryName` can't change. Deploy can set another `ConnectionArn` of the same Git provider, and another `EncryptionKeyArn`, which is your own KMS key. It refuses to remove the key.

AWS refuses to delete a link that a sync configuration uses.

## Sync configuration

```ts [infra/sync.ts]
import { CodeConnectionsSyncConfiguration } from "@notation/aws/resources/codeconnections";

export const network = new CodeConnectionsSyncConfiguration("sync:network", {
  config: {
    SyncType: "CFN_STACK_SYNC",
    ResourceName: "shop-network",
    RepositoryLinkId: infrastructure.outputRef("RepositoryLinkId"),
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

## Permissions

Deploy needs these permissions of `codeconnections`:

| Resource | Permissions |
| :--- | :--- |
| Host | `CreateHost`, `GetHost`, `UpdateHost`, `DeleteHost` |
| Repository link | `CreateRepositoryLink`, `GetRepositoryLink`, `UpdateRepositoryLink`, `DeleteRepositoryLink`, and `PassConnection` and `UseConnection` for the connection |
| Sync configuration | `CreateSyncConfiguration`, `GetSyncConfiguration`, `UpdateSyncConfiguration`, `DeleteSyncConfiguration`, and `PassRepository` for the repository link. Also `iam:PassRole` for the role |

Hosts and repository links also need `ListTagsForResource`, `TagResource` and `UntagResource`. For a host in a VPC, deploy needs these permissions of `ec2` too: `CreateNetworkInterface`, `DeleteNetworkInterface`, `DescribeNetworkInterfaces`, `CreateVpcEndpoint`, `DeleteVpcEndpoints`, `DescribeVpcEndpoints`, `CreateTags`, `DescribeDhcpOptions`, `DescribeSubnets` and `DescribeVpcs`.

AWS creates the role `AWSServiceRoleForGitSync` with the first repository link, so the first deploy also needs permission to create service-linked roles. AWS can ask for the same permissions of `codestar-connections`, the old name of the service.
