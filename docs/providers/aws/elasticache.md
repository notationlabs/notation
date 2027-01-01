# AWS ElastiCache

ElastiCache runs caches that speak the protocol of Valkey, Redis OSS or Memcached. A serverless cache scales by itself. A node-based cluster runs on nodes that you choose. Notation manages serverless caches, backups of both kinds, and the groups that a node-based cluster refers to. It has no resource for the cluster itself yet, so create the cluster with another tool.

| Class                                                                 | Manages                                            | Status       |
| :-------------------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`ElastiCacheServerlessCache`](#serverless-cache)                     | A cache that scales by itself                      | **Untested** |
| [`ElastiCacheServerlessCacheSnapshot`](#backup-of-a-serverless-cache) | A backup of a serverless cache                     | **Untested** |
| [`ElastiCacheSnapshot`](#backup-of-a-cluster)                         | A backup of a cluster or a replication group       | **Untested** |
| [`ElastiCacheCacheSubnetGroup`](#subnet-group)                        | The subnets that a cluster can use                 | **Untested** |
| [`ElastiCacheCacheSecurityGroup`](#cache-security-group)              | A legacy security group for clusters outside a VPC | **Untested** |

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update them in place or destroy them.

ElastiCache is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elasticache")
```

Import the classes from the path of the service, `@notation/aws/resources/elasticache`.

## Names and deletes

**Every name must be in lowercase.** ElastiCache stores names in lowercase, so Notation refuses a name with a capital letter. Deploy fails if the name already exists, and never takes over a resource that it didn't create.

**Destroying a serverless cache deletes its cached data, and destroying a backup deletes the backup.** Deploy doesn't take a final backup of a cache. Create a backup first if you need the data.

Deploy can't see a change that someone made outside your code to a parameter that AWS can't update, or to `SubnetIds` of a subnet group.

All of these resources take `Tags`, an object with a value for each key. You can change the tags in place.

## Serverless cache

This Valkey cache stores up to 5 GB and keeps a daily backup for a week:

```ts [infra/cache.ts]
import { ElastiCacheServerlessCache } from "@notation/aws/resources/elasticache";

export const sessions = new ElastiCacheServerlessCache("sessions", {
  config: {
    ServerlessCacheName: "shop-sessions",
    Description: "Sessions of the shop",
    Engine: "valkey",
    MajorEngineVersion: "8",
    CacheUsageLimits: {
      DataStorage: { Maximum: 5, Unit: "GB" },
      ECPUPerSecond: { Maximum: 5000 },
    },
    SecurityGroupIds: ["sg-0123456789abcdef0"],
    SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    UserGroupId: "shop-users",
    SnapshotRetentionLimit: 7,
    DailySnapshotTime: "03:00",
  },
});
```

Deploy waits until the cache is available.

| Parameter                | Description                                                                           |
| :----------------------- | :------------------------------------------------------------------------------------ |
| `ServerlessCacheName`    | Required, fixed. In lowercase                                                         |
| `Description`            | Required. At most 255 characters. Use `""` for none                                   |
| `Engine`                 | Required. `"valkey"` or `"redis"`                                                     |
| `MajorEngineVersion`     | Required. The version of the engine, such as `"8"`                                    |
| `CacheUsageLimits`       | Required. `DataStorage` in GB and `ECPUPerSecond`, each with a `Maximum` or `Minimum` |
| `SecurityGroupIds`       | Required. The VPC security groups                                                     |
| `UserGroupId`            | Required. The ElastiCache user group whose users can sign in                          |
| `SnapshotRetentionLimit` | Required. The number of days to keep the daily backups, at most `35`                  |
| `DailySnapshotTime`      | Required. The time of the daily backup                                                |
| `SubnetIds`              | Fixed. Defaults to subnets that ElastiCache chooses                                   |
| `KmsKeyId`               | Fixed. The ARN of your own encryption key                                             |
| `SnapshotArnsToRestore`  | Fixed. The ARNs of the backups to fill the new cache from                             |
| `NetworkType`            | Fixed. `"ipv4"`, `"ipv6"` or `"dual_stack"`                                           |
| `ConnectionType`         | Fixed. `"vpc"` or `"public"`                                                          |
| `Integrations`           | Fixed. A list of `{ IntegrationType: "dynamodb" }`                                    |

A **fixed** parameter can't change after the cache is created. Deploy refuses the change.

Several parameters are required although AWS has a default for them, because AWS keeps the old value when an update leaves them out. **`UserGroupId` is required too, so this class can't create a Memcached cache or a cache without a user group.**

## Backup of a serverless cache

```ts [infra/cache.ts]
import { ElastiCacheServerlessCacheSnapshot } from "@notation/aws/resources/elasticache";

export const beforeSale = new ElastiCacheServerlessCacheSnapshot(
  "before-sale",
  {
    config: {
      ServerlessCacheSnapshotName: "shop-sessions-before-sale",
      ServerlessCacheName: "shop-sessions",
    },
  },
);
```

`KmsKeyId` is optional and encrypts the backup with your own key. Only the tags of a backup can change. Notation can't copy an existing backup. You can make up to 24 backups of a cache in 24 hours.

## Backup of a cluster

Set `CacheClusterId` to back up a cluster, or `ReplicationGroupId` to back up a replication group:

```ts [infra/cache.ts]
import { ElastiCacheSnapshot } from "@notation/aws/resources/elasticache";

export const catalogue = new ElastiCacheSnapshot("catalogue", {
  config: {
    SnapshotName: "shop-catalogue-2027",
    ReplicationGroupId: "shop-catalogue",
  },
});
```

`KmsKeyId` is optional. Only the tags can change. The backup stays until you destroy it. Memcached clusters can't be backed up, and Notation can't copy a backup or export it to S3.

## Subnet group

A subnet group names the subnets in which ElastiCache can place the nodes of a cluster:

```ts [infra/cache.ts]
import { ElastiCacheCacheSubnetGroup } from "@notation/aws/resources/elasticache";

export const subnets = new ElastiCacheCacheSubnetGroup("subnets", {
  config: {
    CacheSubnetGroupName: "shop-cache",
    CacheSubnetGroupDescription: "Private subnets of the shop",
    SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
  },
});
```

All three parameters are required, and only the name is fixed. ElastiCache refuses to remove a subnet that a cluster uses, and to delete a group that a cluster uses. A group can have 20 subnets by default.

## Cache security group

A cache security group is only for clusters outside a VPC. **Clusters in a VPC use VPC security groups instead.** The parameters `CacheSecurityGroupName` and `Description` are required and fixed:

```ts [infra/cache.ts]
import { ElastiCacheCacheSecurityGroup } from "@notation/aws/resources/elasticache";

export const legacy = new ElastiCacheCacheSecurityGroup("legacy", {
  config: {
    CacheSecurityGroupName: "shoplegacy",
    Description: "Clusters outside the VPC",
  },
});
```

Notation doesn't manage which EC2 security groups have access through the group. ElastiCache refuses to delete a group that a cluster uses.

## Permissions

Deploy needs these permissions of `elasticache`, and `ListTagsForResource`, `AddTagsToResource` and `RemoveTagsFromResource` for the tags:

| Class                                | Permissions                                                                                               |
| :----------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `ElastiCacheServerlessCache`         | `CreateServerlessCache`, `DescribeServerlessCaches`, `ModifyServerlessCache`, `DeleteServerlessCache`     |
| `ElastiCacheServerlessCacheSnapshot` | `CreateServerlessCacheSnapshot`, `DescribeServerlessCacheSnapshots`, `DeleteServerlessCacheSnapshot`      |
| `ElastiCacheSnapshot`                | `CreateSnapshot`, `DescribeSnapshots`, `DeleteSnapshot`                                                   |
| `ElastiCacheCacheSubnetGroup`        | `CreateCacheSubnetGroup`, `DescribeCacheSubnetGroups`, `ModifyCacheSubnetGroup`, `DeleteCacheSubnetGroup` |
| `ElastiCacheCacheSecurityGroup`      | `CreateCacheSecurityGroup`, `DescribeCacheSecurityGroups`, `DeleteCacheSecurityGroup`                     |
