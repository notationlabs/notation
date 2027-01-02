# Amazon MemoryDB

Amazon MemoryDB is a database that keeps its data in memory and works with Valkey and Redis OSS clients.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

`MemoryDBCluster` was tested on AWS with Valkey and a single shard.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MemoryDBSubnetGroup`](#subnet-group) | The subnets that a cluster can use | **Untested** |
| [`MemoryDBCluster`](#cluster) | A database in one region | Tested |
| [`MemoryDBParameterGroup`](#parameter-group) | Settings of the engine for clusters | **Untested** |
| [`MemoryDBACL`](#access-control-list) | Which users can connect to a cluster | **Untested** |
| [`MemoryDBMultiRegionCluster`](#multi-region-cluster) | A group of clusters that copy data between regions | **Untested** |
| [`MemoryDBUser`](#user) | Who can connect, and which commands they can use | **Untested** |

MemoryDB is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-memorydb")
```

Notation doesn't manage snapshots. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/memorydb`.

- **Names are in lowercase and can't change.** Deploy refuses to take over an existing resource.
- **Most settings are required.** An update keeps a setting that the request leaves out, so deploy couldn't clear it.
- **`Tags` is an object**, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Subnet group

```ts [infra/cache.ts]
import { deployment } from "@notation/core";
import { MemoryDBSubnetGroup } from "@notation/aws/resources/memorydb";

const { app, stage } = deployment();

export const subnets = new MemoryDBSubnetGroup("memorydb:subnets", {
  config: {
    SubnetGroupName: `${app}-${stage}`,
    Description: "Private subnets",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
  },
});
```

Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS. MemoryDB refuses to remove a subnet, or to delete a group, that a cluster uses.

## Cluster

A cluster splits its data into shards, and each shard has a primary node and replicas:

```ts [infra/cache.ts]
import { MemoryDBCluster } from "@notation/aws/resources/memorydb";

export const sessions = new MemoryDBCluster("memorydb:sessions", {
  config: {
    ClusterName: `${app}-${stage}-sessions`,
    Description: "Sessions of the shop",
    NodeType: "db.t4g.small",
    Engine: "valkey",
    EngineVersion: "7.2",
    ParameterGroupName: "default.memorydb-valkey7",
    ACLName: "shop",
    NumShards: 1,
    NumReplicasPerShard: 1,
    SubnetGroupName: `${app}-${stage}`,
    SecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    IpDiscovery: "ipv4",
    MaintenanceWindow: "sun:03:00-sun:04:00",
    SnapshotWindow: "01:00-02:00",
    SnapshotRetentionLimit: 7,
    SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
  },
});
```

**A delete loses the data of the cluster and its automatic snapshots.** Deploy doesn't take a final snapshot, so take a manual one first if you need the data. AWS keeps manual snapshots.

**Set `SnapshotRetentionLimit` to 1 or more** to get a daily snapshot. `0` turns automatic snapshots off.

These settings can't change: `SubnetGroupName`, `Port`, `TLSEnabled`, `KmsKeyId`, `NetworkType`, `DataTiering`, `AutoMinorVersionUpgrade`, `SnapshotName` and `SnapshotArns`. The last two restore a backup into the new cluster. To change one, declare another cluster and move your data to it.

- `EngineVersion` has no patch number. MemoryDB can't go back to an earlier version. If AWS upgrades the cluster itself, change the version in your code too.
- Deploy doesn't notice if someone changes `NumReplicasPerShard` or `SecurityGroupIds` in AWS.
- AWS might refuse a deploy that changes several settings at once, such as the node type and the number of shards. Deploy them one after the other.

**Leave out `MultiRegionClusterName`.** It adds the cluster to a multi-region cluster, but deploy can't delete such a cluster again, because AWS asks for this name in the delete.

## Parameter group

`MemoryDBParameterGroup` is **Untested**, and deploy never replaces it. A parameter group sets how the engine works, such as which keys it evicts when the memory is full:

```ts [infra/cache.ts]
import { MemoryDBParameterGroup } from "@notation/aws/resources/memorydb";

export const settings = new MemoryDBParameterGroup("memorydb:settings", {
  config: {
    ParameterGroupName: `${app}-${stage}`,
    Family: "memorydb_valkey7",
    Parameters: { "maxmemory-policy": "volatile-lru" },
  },
});
```

Pass `settings.outputRef("ParameterGroupName")` as `ParameterGroupName` of a cluster that runs the same engine and version as `Family`.

**A change applies to every cluster that uses the group.** Some policies evict keys, so a change of `maxmemory-policy` can lose data.

- `Parameters` and `Tags` can change. `ParameterGroupName`, `Family` and `Description` can't, and deploy refuses the change.
- Each value is a string. If MemoryDB returns a value in another form than in your code, deploy sets it again each time.
- When you remove a parameter from your code, deploy resets it to its default. Deploy doesn't see parameters that someone set in AWS and that aren't in your code, because MemoryDB doesn't mark them.
- If MemoryDB refuses a parameter of a new group, deploy deletes the group again and stops with the reason.

MemoryDB refuses to delete a group that a cluster uses. Give the cluster another group first.

## User

A user signs in with an IAM role, and its access string says which keys and commands it can use:

```ts [infra/cache.ts]
import { MemoryDBUser } from "@notation/aws/resources/memorydb";

export const shopUser = new MemoryDBUser("memorydb:shop-app", {
  config: {
    UserName: "shop-app",
    AuthenticationMode: { Type: "iam" },
    AccessString: "on ~shop:* +@read +@write", // ← keys that start with "shop:"
  },
});
```

**A user can't have a password here.** Notation would store it as plain text, so deploy refuses `Passwords`. With `iam`, the application needs the permission `memorydb:Connect` for the cluster and the user, and the cluster must run Valkey, or Redis OSS 7.0 or later.

`AccessString` and `Tags` can change. Deploy can't see it if someone changes `AuthenticationMode` in AWS.

**Destroying a user also removes it from every access control list**, so applications that use it can no longer connect. If you create the user again, deploy can't add it back to those lists.

## Access control list

An access control list (ACL) names the users that can connect to a cluster. A cluster takes its name as `ACLName`:

```ts [infra/cache.ts]
import { MemoryDBACL } from "@notation/aws/resources/memorydb";

export const access = new MemoryDBACL("memorydb:access", {
  config: {
    ACLName: `${app}-${stage}`,
    UserNames: ["shop-app", "shop-admin"],
  },
});
```

**Deploy can't add or remove users of an ACL**, and doesn't notice if someone does that in AWS. To change the users, declare an ACL with another ID and name, set `ACLName` of the cluster to it and deploy. Then remove the old ACL. Only `Tags` can change.

Take the ACL off its clusters before you delete it. The users stay.

## Multi-region cluster

A multi-region cluster is a group that regional clusters join:

```ts [infra/cache.ts]
import { MemoryDBMultiRegionCluster } from "@notation/aws/resources/memorydb";

export const global = new MemoryDBMultiRegionCluster("memorydb:global", {
  config: {
    MultiRegionClusterNameSuffix: `${app}-${stage}`,
    Description: "Sessions in every region",
    NodeType: "db.r7g.xlarge",
    Engine: "valkey",
    EngineVersion: "7.3",
    MultiRegionParameterGroupName: "default.memorydb-valkey7.multiregion",
    NumShards: 1,
    TLSEnabled: true,
  },
});
```

AWS adds a prefix to the name, and the output `MultiRegionClusterName` is the full name. Add regional clusters to the group outside Notation, and delete them there before you delete the group.

The engine must be Valkey 7.3 or later, on R7g nodes of size `xlarge` or larger. `MultiRegionClusterNameSuffix`, `Engine` and `TLSEnabled` can't change. A change of the node type, the version or the number of shards applies to the clusters in every region. Deploy doesn't wait until AWS has finished it.

## Permissions

| Resource | Permissions |
| :--- | :--- |
| Subnet group | `memorydb:CreateSubnetGroup`, `memorydb:DescribeSubnetGroups`, `memorydb:UpdateSubnetGroup`, `memorydb:DeleteSubnetGroup` |
| Cluster | `memorydb:CreateCluster`, `memorydb:DescribeClusters`, `memorydb:UpdateCluster`, `memorydb:DeleteCluster` |
| Parameter group | `memorydb:CreateParameterGroup`, `memorydb:DescribeParameterGroups`, `memorydb:DescribeParameters`, `memorydb:UpdateParameterGroup`, `memorydb:ResetParameterGroup`, `memorydb:DeleteParameterGroup` |
| Access control list | `memorydb:CreateAcl`, `memorydb:DescribeAcls`, `memorydb:DeleteAcl` |
| Multi-region cluster | `memorydb:CreateMultiRegionCluster`, `memorydb:DescribeMultiRegionClusters`, `memorydb:UpdateMultiRegionCluster`, `memorydb:DeleteMultiRegionCluster` |
| Tags of these resources | `memorydb:ListTags`, `memorydb:TagResource`, `memorydb:UntagResource` |
| User | `memorydb:CreateUser`, `memorydb:DescribeUsers`, `memorydb:UpdateUser`, `memorydb:DeleteUser` |
