# AWS ElastiCache

ElastiCache runs caches that speak the protocol of Valkey, Redis OSS or Memcached. A serverless cache scales by itself. A node-based cluster runs on nodes that you choose. Notation manages both kinds, their backups, the users that can sign in, and the groups that a node-based cluster refers to.

| Class                                                                 | Manages                                            | Status       |
| :-------------------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`ElastiCacheServerlessCache`](#serverless-cache)                     | A cache that scales by itself                      | **Untested** |
| [`ElastiCacheReplicationGroup`](#replication-group)                   | A Valkey or Redis OSS cache with replicas and shards | Tested |
| [`ElastiCacheCacheCluster`](#cluster)                                 | A Memcached cluster, or one Valkey or Redis OSS node | Tested |
| [`ElastiCacheCacheParameterGroup`](#parameter-group)                  | The engine parameters of a cluster | |
| [`ElastiCacheUser`](#user)                                            | Who can sign in, and what they can do              | Tested |
| [`ElastiCacheUserGroup`](#user-group)                                 | The users that can sign in to a cache              | Tested |
| [`ElastiCacheServerlessCacheSnapshot`](#backup-of-a-serverless-cache) | A backup of a serverless cache                     | **Untested** |
| [`ElastiCacheSnapshot`](#backup-of-a-cluster)                         | A backup of a cluster or a replication group       | **Untested** |
| [`ElastiCacheCacheSubnetGroup`](#subnet-group)                        | The subnets that a cluster can use                 | **Untested** |
| [`ElastiCacheCacheSecurityGroup`](#cache-security-group)              | A legacy security group for clusters outside a VPC | **Untested** |

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update them in place or destroy them.

The replication group was tested on AWS with Valkey and without shards, the cluster with Memcached, and the users with a password and with IAM. Redis OSS and several shards are untested.

ElastiCache is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elasticache")
```

Import the classes from the path of the service, `@notation/aws/resources/elasticache`.

## Names and deletes

**Every name must be in lowercase.** ElastiCache stores names in lowercase, so Notation refuses a name with a capital letter. Deploy fails if the name already exists, and never takes over a resource that it didn't create.

**Destroying a cache deletes its cached data, and destroying a backup deletes the backup.** A replication group and a Valkey or Redis OSS cluster can take a [final backup](#delete-a-replication-group). Deploy takes none of a serverless cache, so create one first if you need the data.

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
| `UserGroupId`            | Required. The [user group](#user-group) whose users can sign in                       |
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

## Replication group

Deploy never replaces `ElastiCacheReplicationGroup`. A replication group is a Valkey or Redis OSS cache on nodes that you choose. Each of its shards has a primary node, which takes the writes, and up to 5 replicas with a copy of the data:

```ts [infra/cache.ts]
import { ElastiCacheReplicationGroup } from "@notation/aws/resources/elasticache";

export const catalogue = new ElastiCacheReplicationGroup("catalogue", {
  config: {
    ReplicationGroupId: "shop-catalogue",
    ReplicationGroupDescription: "Products of the shop",
    Engine: "valkey",
    EngineVersion: "8.0",
    CacheNodeType: "cache.t4g.small",
    ClusterMode: "disabled", // <- one shard
    ReplicasPerNodeGroup: 1,
    AutomaticFailoverEnabled: true,
    TransitEncryptionEnabled: true,
    AtRestEncryptionEnabled: true,
    SnapshotRetentionLimit: 7,
    FinalSnapshotIdentifier: "shop-catalogue-final",
  },
});
```

Deploy waits until the nodes are available. The outputs are `ARN`, and `PrimaryEndpointAddress` and `ReaderEndpointAddress`, or `ConfigurationEndpointAddress` in cluster mode.

With `ClusterMode: "enabled"`, the data is split over `NumNodeGroups` shards. Cluster mode needs `AutomaticFailoverEnabled: true`.

### Password

Clients can sign in with a password, which ElastiCache calls an AUTH token. **Pass it from a [credential source](../../core/secrets.md), because Notation would store a plain string in its state.** Deploy refuses a plain string.

```ts [infra/cache.ts]
import { sources } from "@notation/std/resources";

const token = new sources.Env("cache-token", {
  config: { key: "CACHE_TOKEN", version: "1" }, // <- raise it with each new token
});

// In the config of the replication group
AuthToken: token.credentials.value,
```

The `version` matters, because deploy sends the token again when its source changes. Without `version` or `track`, the source changes on every deploy.

Deploy rotates a token in two steps, so that clients can move to the new one:

1. Store the new token and raise `version`. Remove `AuthTokenUpdateStrategy` from your code, or set it to `"ROTATE"`. Deploy then adds the new token next to the old one.
2. After all clients use the new token, set `AuthTokenUpdateStrategy: "SET"` and raise `version` again. Only the new token is then left.

**Don't leave `"SET"` in your code for the next rotation.** Deploy would then replace the old token at once, and clients that still use it could no longer sign in.

Deploy doesn't remove a token, because clients without a password could then connect. To move to user groups, set `UserGroupIds`, turn the token off in ElastiCache, and then remove `AuthToken` from your code.

### Changes that deploy refuses

Deploy makes one change after another, and waits for each. If it stops halfway, the next deploy goes on. It refuses these changes:

- **Fewer shards**, because Notation can't tell whether their data would be lost. Remove the shards in ElastiCache first, then lower `NumNodeGroups`. Deploy also fails if something else, such as auto scaling, added a shard.
- An older `EngineVersion`, or a change from Valkey to Redis OSS. Deploy ignores a newer version than the one in your code, because AWS can install one.
- A change of `ClusterMode` from `disabled` to `enabled`. Deploy `compatible` first, move the clients, then deploy `enabled`. You can't leave `enabled` again.
- Encryption in transit without `TransitEncryptionMode: "preferred"` on an existing group. Clients without encryption could no longer connect. Change the mode to `required` later.
- The removal of an optional setting. ElastiCache keeps its value, so set the value that you want instead.

Notation can't add a group to a global datastore, make a group from an existing cluster, or set each shard's slots and zones.

### Delete a replication group

**Deleting a replication group deletes its data.** With `FinalSnapshotIdentifier`, ElastiCache first takes a backup with that name. Deploy the name before you delete the group, because deploy uses the name from its state. The delete fails if a backup already has the name.

### Replication group reference

| Parameter | Description |
| :--- | :--- |
| `ReplicationGroupId` | Required, fixed. At most 40 lowercase letters, digits and hyphens |
| `ReplicationGroupDescription` | Required |
| `Engine` | Required. `"valkey"` or `"redis"` |
| `EngineVersion` | The version, such as `"8.0"` |
| `CacheNodeType` | Required. The size of each node |
| `ClusterMode` | Required. `"disabled"`, `"compatible"` or `"enabled"` |
| `NumNodeGroups` | The number of shards. Defaults to 1 |
| `ReplicasPerNodeGroup` | Required. The replicas of each shard, 0 to 5 |
| `AutomaticFailoverEnabled`, `MultiAZEnabled` | Whether a replica takes over, and whether the nodes are in several Availability Zones |
| `TransitEncryptionEnabled`, `TransitEncryptionMode` | Encryption of connections. The mode is `"preferred"` or `"required"` |
| `AtRestEncryptionEnabled`, `KmsKeyId` | Fixed. Encryption of stored data |
| `AuthToken`, `AuthTokenUpdateStrategy` | The password, and `"ROTATE"` or `"SET"` for a new one |
| `UserGroupIds` | At most one [user group](#user-group) |
| `CacheParameterGroupName`, `SecurityGroupIds` | The parameter group and the VPC security groups |
| `CacheSubnetGroupName`, `NetworkType`, `Port`, `PreferredCacheClusterAZs` | Fixed. Where the nodes run |
| `IpDiscovery` | `"ipv4"` or `"ipv6"` |
| `SnapshotRetentionLimit`, `SnapshotWindow` | The days to keep daily backups, and their time in UTC |
| `SnapshotArns`, `SnapshotName`, `ServerlessCacheSnapshotName` | Fixed. The backup that fills the new group |
| `PreferredMaintenanceWindow`, `AutoMinorVersionUpgrade` | The weekly window in UTC, such as `"sun:05:00-sun:06:00"`, and minor upgrades by AWS |
| `NotificationTopicArn` | The SNS topic for events |
| `LogDeliveryConfigurations` | Up to one destination for each of `slow-log` and `engine-log` |
| `DataTieringEnabled` | Fixed. Also stores data on SSDs |
| `Durability` | `"default"`, `"async"`, `"sync"` or `"disabled"` |
| `FinalSnapshotIdentifier` | The name of the backup that a delete takes |

**Deploy applies changes at once, and not in the maintenance window.** ElastiCache then also applies the changes that already wait for the window, such as one that you scheduled in the console. A new node type or version can interrupt connections.

## Cluster

Deploy never replaces `ElastiCacheCacheCluster`. It makes a Memcached cluster of 1 to 40 nodes, or a single node of Valkey or Redis OSS. Use a [replication group](#replication-group) for Valkey or Redis OSS with replicas, several shards or a password.

```ts [infra/cache.ts]
import { ElastiCacheCacheCluster } from "@notation/aws/resources/elasticache";

export const pages = new ElastiCacheCacheCluster("pages", {
  config: {
    CacheClusterId: "shop-pages",
    Engine: "memcached",
    EngineVersion: "1.6",
    CacheNodeType: "cache.t4g.micro",
    NumCacheNodes: 2,
  },
});
```

The outputs are `ARN`, `NodeEndpoints`, and `ConfigurationEndpointAddress` for Memcached.

Memcached keeps its data only in the memory of its nodes, so these rules protect the data:

- **Lowering `NumCacheNodes` removes the newest nodes and their data.** Deploy refuses it if the cluster has more nodes than deploy made. Set the live number first, and lower it after that.
- **Deploy refuses a change to `CacheNodeType` or `EngineVersion` of a Memcached cluster**, because that can delete all data. Declare another cluster and move the clients.
- **Deploy refuses every update of a Memcached cluster, except of its tags, while a change of its nodes, node type or version waits for the maintenance window.** An update would apply that change at once. Apply or cancel it in ElastiCache first.
- Deploy never reboots a cluster.

Valkey and Redis OSS can change both in place, but can't go back to an older version. `FinalSnapshotIdentifier` takes a last backup, as for a replication group. Memcached has no backups.

The parameters that both classes have mean the same. A cluster also has `AZMode`, `PreferredAvailabilityZone` and `PreferredAvailabilityZones`, which are fixed, as is `TransitEncryptionEnabled`. Notation can't add a cluster to an existing replication group or place it on an Outpost.

## Parameter group

A parameter group sets parameters of the engine, such as what it does when the memory is full:

```ts [infra/cache.ts]
import { ElastiCacheCacheParameterGroup } from "@notation/aws/resources/elasticache";

export const parameters = new ElastiCacheCacheParameterGroup("parameters", {
  config: {
    CacheParameterGroupName: "shop-valkey8",
    CacheParameterGroupFamily: "valkey8",
    Description: "Drops the least used keys",
    Parameters: { "maxmemory-policy": "allkeys-lru" },
  },
});
```

Pass `parameters.outputRef("CacheParameterGroupName")` as `CacheParameterGroupName` of a cluster or a replication group.

**`Parameters` is the complete list.** Deploy resets every other parameter to the default of the family, also one that someone set outside your code. Each value is a string. Some parameters only take effect after a reboot of the nodes, which deploy doesn't do.

Only `Parameters` and `Tags` can change in place. For a change of `CacheParameterGroupFamily` or `Description`, deploy replaces the group, and ElastiCache refuses to delete a group that a cache uses. Declare a new group with another name, move the caches to it, and then remove the old one.

If ElastiCache refuses a parameter of a new group, deploy deletes the new group again.

## User

Deploy never replaces `ElastiCacheUser`. A user has a name, a way to sign in, and the commands and keys that it can use. Add it to a [user group](#user-group) to give it access to a cache:

```ts [infra/cache.ts]
import { sources } from "@notation/std/resources";
import { ElastiCacheUser } from "@notation/aws/resources/elasticache";

const password = new sources.Env("checkout-password", {
  config: { key: "CHECKOUT_PASSWORD", version: "1" }, // <- raise it with each new password
});

export const checkout = new ElastiCacheUser("checkout", {
  config: {
    UserId: "shop-checkout",
    UserName: "checkout",
    Engine: "valkey",
    AccessString: "on ~cart:* +@read +@write",
    AuthenticationMode: { Type: "password" },
    Passwords: [password.credentials.value],
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `UserId` | Required, fixed. At most 40 lowercase letters, digits and hyphens |
| `UserName` | Required, fixed. The name that clients sign in with |
| `Engine` | Required. `"valkey"` or `"redis"`. Deploy refuses a change from Valkey to Redis OSS |
| `AccessString` | Required. The rules of the user in the syntax of Valkey's access control lists |
| `AuthenticationMode` | Required. `Type` is `"password"`, `"iam"` or `"no-password-required"` |
| `Passwords` | One or two passwords, only with `"password"` |
| `Tags` | The tags as an object |

The output is `ARN`.

- **With `"iam"`, `UserName` must equal `UserId`.** Clients then sign in with a token of their IAM role.
- **With `"no-password-required"`, everyone who can reach the cache can sign in as this user.**
- **If each deploy plans the same change to `AccessString`**, ElastiCache stores your rules in another form. Copy the form that it shows into your code.

**When you remove a user, its clients lose their access.** ElastiCache refuses to delete the user `default` of a group.

### Passwords

**Each password must come from a credential source**, so that it doesn't get into the state. Deploy refuses a plain string, and it refuses password rules such as `>secret` in `AccessString`.

A user can have two passwords, so that clients can move to a new one. Make a second credential source, and **put the new password first**:

```ts [infra/cache.ts]
Passwords: [newPassword.credentials.value, password.credentials.value],
```

After all clients use the new password, remove the old one from the list and raise the `version` of the source that stays. ElastiCache needs all passwords in each update, and deploy only knows those that changed at their place in the list. It refuses an update if it doesn't know one.

Deploy can't see if someone changed a password outside your code. It only sees how many there are. Clients that are already connected stay connected after a password changes.

## User group

Deploy never replaces `ElastiCacheUserGroup`. It holds the users that can sign in to a cache:

```ts [infra/cache.ts]
import { ElastiCacheUserGroup } from "@notation/aws/resources/elasticache";

export const users = new ElastiCacheUserGroup("users", {
  config: {
    UserGroupId: "shop-users",
    Engine: "valkey",
    UserIds: [checkout.outputRef("UserId")],
  },
});
```

Use `users.outputRef("UserGroupId")` as the `UserGroupId` of a serverless cache, or in the `UserGroupIds` of a replication group. All three parameters are required, and `Tags` is optional. Only `UserGroupId` is fixed, but deploy refuses a change from Valkey to Redis OSS. The output is `ARN`.

- **`UserIds` is the complete list.** Deploy removes every other user from the group, which cuts off its clients.
- **A group for Redis OSS needs a user with the `UserName` `default`.** ElastiCache has a ready-made one with the ID `default`, which can do everything without a password. Make your own instead.
- **A group for Valkey can't have the ready-made `default`**, and needs no user with that name.
- **Deploy refuses to delete a group that a cache uses.** Give the cache another group first.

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
| `ElastiCacheReplicationGroup`        | `CreateReplicationGroup`, `DescribeReplicationGroups`, `DescribeCacheClusters`, `ModifyReplicationGroup`, `IncreaseReplicaCount`, `DecreaseReplicaCount`, `ModifyReplicationGroupShardConfiguration`, `DeleteReplicationGroup`, and `CreateSnapshot` for a final backup |
| `ElastiCacheCacheCluster`            | `CreateCacheCluster`, `DescribeCacheClusters`, `ModifyCacheCluster`, `DeleteCacheCluster`, and `CreateSnapshot` for a final backup |
| `ElastiCacheCacheParameterGroup`     | `CreateCacheParameterGroup`, `DescribeCacheParameterGroups`, `DescribeCacheParameters`, `ModifyCacheParameterGroup`, `ResetCacheParameterGroup`, `DeleteCacheParameterGroup` |
| `ElastiCacheUser`                    | `CreateUser`, `DescribeUsers`, `ModifyUser`, `DeleteUser`                                                 |
| `ElastiCacheUserGroup`               | `CreateUserGroup`, `DescribeUserGroups`, `ModifyUserGroup`, `DeleteUserGroup`                             |
| `ElastiCacheServerlessCacheSnapshot` | `CreateServerlessCacheSnapshot`, `DescribeServerlessCacheSnapshots`, `DeleteServerlessCacheSnapshot`      |
| `ElastiCacheSnapshot`                | `CreateSnapshot`, `DescribeSnapshots`, `DeleteSnapshot`                                                   |
| `ElastiCacheCacheSubnetGroup`        | `CreateCacheSubnetGroup`, `DescribeCacheSubnetGroups`, `ModifyCacheSubnetGroup`, `DeleteCacheSubnetGroup` |
| `ElastiCacheCacheSecurityGroup`      | `CreateCacheSecurityGroup`, `DescribeCacheSecurityGroups`, `DeleteCacheSecurityGroup`                     |
