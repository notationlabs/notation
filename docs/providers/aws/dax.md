# Amazon DynamoDB Accelerator

Amazon DynamoDB Accelerator (DAX) is a cache for [DynamoDB](./dynamodb.md) tables. Your application connects to a DAX cluster, which answers from memory if it can.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

`DAXCluster` was tested on AWS with encryption, but without reading a table through it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DAXCluster`](#cluster) | The nodes of a cache | Tested |
| [`DAXSubnetGroup`](#subnet-group) | The subnets that a cluster can use | **Untested** |
| [`DAXParameterGroup`](#parameter-group) | A named set of cache settings | **Untested** |

DAX is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-dax")
```

Import the classes from the path of the service, `@notation/aws/resources/dax`. Names are in lowercase and can't change, and deploy refuses to take over an existing cluster or group. DAX refuses to delete a group that a cluster uses.

## Subnet group

The subnets must belong to the same VPC:

```ts [infra/cache.ts]
import { deployment } from "@notation/core";
import { DAXSubnetGroup } from "@notation/aws/resources/dax";

const { app, stage } = deployment();

export const subnets = new DAXSubnetGroup("dax:subnets", {
  config: {
    SubnetGroupName: `${app}-${stage}`,
    Description: "Private subnets",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
  },
});
```

Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS.

## Parameter group

```ts [infra/cache.ts]
import { DAXParameterGroup } from "@notation/aws/resources/dax";

export const settings = new DAXParameterGroup("dax:settings", {
  config: {
    ParameterGroupName: `${app}-${stage}`,
    Description: "Cache settings of the shop",
  },
});
```

**Notation creates the group with the default settings of DAX and can't change them.** Set how long DAX keeps items and queries in the DAX console or with the AWS CLI. Deploy leaves the values that you set there. A delete loses them.

The description can't change either.

## Cluster

Deploy never replaces `DAXCluster`. It uses the two groups above:

```ts [infra/cache.ts]
import { DAXCluster } from "@notation/aws/resources/dax";

export const cache = new DAXCluster("dax:cache", {
  config: {
    ClusterName: "shop-cache",
    NodeType: "dax.t3.small",
    ReplicationFactor: 3, // ← the number of nodes
    IamRoleArn: "arn:aws:iam::123456789012:role/shop-dax",
    SecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    SubnetGroupName: subnets.outputRef("SubnetGroupName"),
    ParameterGroupName: settings.outputRef("ParameterGroupName"),
    SSESpecification: { Enabled: true },
    ClusterEndpointEncryptionType: "TLS",
  },
});
```

Deploy waits until the cluster is available. Give your application the output `URL`. The other outputs are `ClusterArn`, `Endpoint` and `Port`.

**Anyone who can connect to the cluster gets the access of its role**, so give `IamRoleArn` only the tables and actions that the application needs, and allow only its security group.

| Parameter | Description |
| :--- | :--- |
| `ClusterName`, `NodeType`, `IamRoleArn` | Required. Can't change |
| `ReplicationFactor` | Required. From 1 to 11 nodes. AWS recommends at least 3 for production |
| `SecurityGroupIds` | Required. DAX would use the default security group of the VPC without it |
| `Description`, `ParameterGroupName` | Can change. Deploy refuses to remove them, because AWS doesn't document how |
| `PreferredMaintenanceWindow` | When DAX updates the nodes, in UTC, such as `"sun:05:00-sun:06:00"` |
| `NotificationTopicArn` | An SNS topic for messages about the cluster. Deploy turns the messages off when you remove it |
| `SubnetGroupName`, `NetworkType` | Can't change |
| `SSESpecification`, `ClusterEndpointEncryptionType` | Encryption on the disks and of connections. Both are off by default, and can't change |
| `Tags` | An object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code |

**Deploy refuses a change that needs a new cluster**, because a new one has another endpoint and an empty cache. To make one, declare another cluster with its own name and move the application to it.

With a lower `ReplicationFactor`, DAX chooses which nodes it removes. Notation can't choose them, or the Availability Zones of the nodes. After a change of `ParameterGroupName`, reboot the nodes in the DAX console if DAX says that the change is pending.

**Destroying a cluster empties the cache.** DAX writes each change to DynamoDB first, so the tables keep their data. The application needs another way to reach them, because the endpoint is gone.

If a create is interrupted, the cluster might exist without Notation knowing it. Deploy then refuses the name. Delete the cluster in DAX before you deploy again.

## Permissions

| Resource | Permissions |
| :--- | :--- |
| Subnet group | `dax:CreateSubnetGroup`, `dax:DescribeSubnetGroups`, `dax:UpdateSubnetGroup`, `dax:DeleteSubnetGroup` |
| Parameter group | `dax:CreateParameterGroup`, `dax:DescribeParameterGroups`, `dax:DeleteParameterGroup` |
| Cluster | `dax:CreateCluster`, `dax:DescribeClusters`, `dax:UpdateCluster`, `dax:IncreaseReplicationFactor`, `dax:DecreaseReplicationFactor`, `dax:DeleteCluster`, `dax:ListTags`, `dax:TagResource`, `dax:UntagResource`, and `iam:PassRole` for the role |

`dax:DescribeClusters` needs the permission on all resources (`*`).
