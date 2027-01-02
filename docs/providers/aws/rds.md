# AWS RDS

RDS runs relational databases, including Aurora clusters. Notation manages resources that surround a database, such as subnet groups, proxies and endpoints. It has no resource for a DB instance or a DB cluster yet, so create the database with another tool and pass its identifier or ARN.

| Class                                             | Manages                                                       | Status       |
| :------------------------------------------------ | :------------------------------------------------------------ | :----------- |
| [`RDSDBSubnetGroup`](#subnet-group)               | The subnets that a database can be placed in                  |              |
| [`RDSDBProxy`](#proxy)                            | A pool of connections between your application and a database | **Untested** |
| [`RDSDBProxyEndpoint`](#proxy-endpoint)           | Another address of a proxy, for reads or for another VPC      | **Untested** |
| [`RDSDBClusterEndpoint`](#cluster-endpoint)       | An address for some of the instances of an Aurora cluster     | **Untested** |
| [`RDSDBShardGroup`](#shard-group)                 | The compute of an Aurora PostgreSQL Limitless Database        | **Untested** |
| [`RDSGlobalCluster`](#global-database)            | An Aurora database with clusters in several Regions           | **Untested** |
| [`RDSBlueGreenDeployment`](#bluegreen-deployment) | A staging copy of a database that can take over from it       | **Untested** |
| [`RDSBranch`](#branch)                            | A temporary copy of an Aurora PostgreSQL cluster              | **Untested** |
| [`RDSEventSubscription`](#event-subscription)     | Messages to an SNS topic about events of your databases       | **Untested** |

> **Untested resources only follow AWS's documentation.** No test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update them in place or destroy them.

RDS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-rds")
```

Import the classes from the path of the service, `@notation/aws/resources/rds`.

## Changes and deletes

The tables below call a parameter **fixed** if it can't change after the resource is created. Deploy refuses such a change, and can't see one that was made outside your code. The name of each resource is fixed too, except that a new name [replaces a subnet group](#subnet-group).

Deploy fails if the name already exists, and never takes over a resource that it didn't create. It waits until a new proxy, endpoint, shard group, global database, blue/green deployment or branch is available. It also waits until a deleted one is gone, except for a global database.

All of these resources except the blue/green deployment take `Tags`, an object with a value for each key. You can change the tags in place.

**AWS can return a list in another order than your code**, such as the security groups of a proxy. Every deploy then shows a change. If this happens, write the list in the order that AWS returned.

## Subnet group

A subnet group tells RDS which subnets of a VPC a database can use. Create the group here, then give its name to the database:

```ts [infra/database.ts]
import { RDSDBSubnetGroup } from "@notation/aws/resources/rds";

export const subnets = new RDSDBSubnetGroup("subnets", {
  config: {
    DBSubnetGroupName: "shop-database",
    DBSubnetGroupDescription: "Private subnets of the shop",
    Subnets: [
      { SubnetIdentifier: "subnet-0fedcba9876543210" },
      { SubnetIdentifier: "subnet-0123456789abcdef0" },
    ],
  },
});
```

| Parameter                  | Description                                                                                                                            |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `DBSubnetGroupName`        | Required. Up to 255 lowercase letters, digits, periods, underscores, spaces and hyphens, starting with a letter. It can't be `default` |
| `DBSubnetGroupDescription` | Required. It can't be empty                                                                                                            |
| `Subnets`                  | Required. Up to 20 subnets of one VPC, in at least two Availability Zones. Each is an object with a `SubnetIdentifier`                 |

Deploy can change the description, the subnets and the tags in place. The order of the subnets doesn't matter.

**A new name replaces the group.** Deploy deletes the old group before it creates the new one. AWS refuses to delete a group while a database uses it, so move the database to another group first. A subnet group is free and holds no data.

## Proxy

Many short connections, such as those of Lambda functions, can exhaust a database. A proxy shares a smaller number of database connections between them:

```ts [infra/database.ts]
import { RDSDBProxy } from "@notation/aws/resources/rds";

export const proxy = new RDSDBProxy("proxy", {
  config: {
    DBProxyName: "shop-proxy",
    EngineFamily: "POSTGRESQL",
    RoleArn: "arn:aws:iam::123456789012:role/shop-proxy",
    VpcSubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    DefaultAuthScheme: "IAM_AUTH",
    Auth: [],
    RequireTLS: true,
    DebugLogging: false,
  },
});
```

**A new proxy has no database.** Register the database with another tool, such as the AWS console. Notation doesn't manage the target group, which also has the settings of the connection pool.

| Parameter                     | Description                                                                                          |
| :---------------------------- | :--------------------------------------------------------------------------------------------------- |
| `DBProxyName`                 | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                         |
| `EngineFamily`                | Required, fixed. `"MYSQL"`, `"POSTGRESQL"` or `"SQLSERVER"`                                          |
| `RoleArn`                     | Required. The role that the proxy uses to read the secrets or to sign in with IAM                    |
| `VpcSubnetIds`                | Required, fixed. Subnets in at least two Availability Zones of a VPC                                 |
| `VpcSecurityGroupIds`         | Required. The VPC security groups                                                                    |
| `DefaultAuthScheme`           | Required. `"IAM_AUTH"` to sign in to the database with IAM, or `"NONE"` to use the secrets in `Auth` |
| `Auth`                        | Required. A list of the secrets that the proxy signs in with. It can only be empty with `"IAM_AUTH"` |
| `RequireTLS`                  | Required. Whether clients must use TLS                                                               |
| `DebugLogging`                | Required. Whether the proxy logs details of queries                                                  |
| `IdleClientTimeout`           | Seconds before the proxy closes an idle connection, up to `28800`. Defaults to `1800`                |
| `EndpointNetworkType`         | Fixed. `"IPV4"`, `"IPV6"` or `"DUAL"`. Defaults to `"IPV4"`                                          |
| `TargetConnectionNetworkType` | Fixed. `"IPV4"` or `"IPV6"`. Defaults to `"IPV4"`                                                    |

Set `AuthScheme`, `SecretArn`, `IAMAuth` and `ClientPasswordAuthType` of each entry in `Auth`. If you leave one out and AWS returns its default, every deploy shows a change.

RDS probably turns `DebugLogging` off after 24 hours. If your code has `true`, the next deploy turns it on again.

Destroying a proxy also deletes all of its endpoints, and clients can't connect through it anymore. The database stays. **AWS bills a proxy by the size of its database, even without traffic.**

## Proxy endpoint

This endpoint only takes reads, and sends them to the reader instances of the cluster behind the proxy:

```ts [infra/database.ts]
import { RDSDBProxyEndpoint } from "@notation/aws/resources/rds";

export const reports = new RDSDBProxyEndpoint("reports", {
  config: {
    DBProxyEndpointName: "shop-reports",
    DBProxyName: "shop-proxy",
    VpcSubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    TargetRole: "READ_ONLY",
  },
});
```

| Parameter             | Description                                                                                       |
| :-------------------- | :------------------------------------------------------------------------------------------------ |
| `DBProxyEndpointName` | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                      |
| `DBProxyName`         | Required, fixed. The proxy                                                                        |
| `VpcSubnetIds`        | Required, fixed. They can be in another VPC of the same Region                                    |
| `VpcSecurityGroupIds` | Required. The only parameter that can change, except for the tags                                 |
| `TargetRole`          | Fixed. `"READ_WRITE"` or `"READ_ONLY"`, which needs a reader instance. Defaults to `"READ_WRITE"` |
| `EndpointNetworkType` | Fixed. `"IPV4"`, `"IPV6"` or `"DUAL"`. Defaults to `"IPV4"`                                       |

AWS bills each endpoint. A proxy can have 20 of them.

## Cluster endpoint

An Aurora cluster has an address for its writer and another for its readers. A custom endpoint is a further address for the instances that you choose:

```ts [infra/database.ts]
import { RDSDBClusterEndpoint } from "@notation/aws/resources/rds";

export const analytics = new RDSDBClusterEndpoint("analytics", {
  config: {
    DBClusterEndpointIdentifier: "shop-analytics",
    DBClusterIdentifier: "shop",
    CustomEndpointType: "READER",
    StaticMembers: ["shop-reader-3"],
  },
});
```

| Parameter                     | Description                                                                     |
| :---------------------------- | :------------------------------------------------------------------------------ |
| `DBClusterEndpointIdentifier` | Required, fixed. At most 63 characters, in lowercase                            |
| `DBClusterIdentifier`         | Required, fixed. The Aurora cluster                                             |
| `CustomEndpointType`          | Required. `"READER"` or `"ANY"`. AWS's documentation disagrees about `"WRITER"` |
| `StaticMembers`               | The instances in the endpoint. New instances don't join it                      |
| `ExcludedMembers`             | The instances to leave out. All other instances of the type are in the endpoint |

Set either `StaticMembers` or `ExcludedMembers`. You can change the members while clients are connected. A cluster can have 5 custom endpoints by default.

## Shard group

A shard group is the routers and shards of an Aurora PostgreSQL Limitless Database. The cluster must already use a `-limitless` engine version:

```ts [infra/database.ts]
import { RDSDBShardGroup } from "@notation/aws/resources/rds";

export const shards = new RDSDBShardGroup("shards", {
  config: {
    DBShardGroupIdentifier: "shop-shards",
    DBClusterIdentifier: "shop-limitless",
    MinACU: 16,
    MaxACU: 64,
    PubliclyAccessible: false,
  },
});
```

| Parameter                | Description                                                                                        |
| :----------------------- | :------------------------------------------------------------------------------------------------- |
| `DBShardGroupIdentifier` | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                       |
| `DBClusterIdentifier`    | Required, fixed. The cluster, which can have a single shard group                                  |
| `MinACU`, `MaxACU`       | Required. The range of the capacity of the whole group, from `16` to `6144` Aurora capacity units  |
| `ComputeRedundancy`      | The number of standbys of each shard, `0`, `1` or `2`. Defaults to `0`                             |
| `PubliclyAccessible`     | Fixed. Whether the address is public. Set it, because AWS's documentation disagrees on the default |

**Destroying a shard group deletes its routers and shards, so clients can't reach the database.** AWS keeps the storage of the cluster. AWS only deletes the cluster after its shard group.

If a change of the capacity needs a restart, restart the shard group yourself. Deploy doesn't do it. Deploy can also finish before the change does, because AWS doesn't document the statuses in between.

## Global database

A global database joins a primary Aurora cluster with read-only clusters in other Regions. Create it empty, then create its clusters in it with another tool:

```ts [infra/database.ts]
import { RDSGlobalCluster } from "@notation/aws/resources/rds";

export const world = new RDSGlobalCluster("world", {
  config: {
    GlobalClusterIdentifier: "shop-world",
    Engine: "aurora-postgresql",
    EngineVersion: "16.6",
    StorageEncrypted: true,
    DeletionProtection: true,
  },
});
```

| Parameter                   | Description                                                                                                                            |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `GlobalClusterIdentifier`   | Required, fixed. In lowercase                                                                                                          |
| `Engine`                    | Fixed. `"aurora-mysql"` or `"aurora-postgresql"`                                                                                       |
| `EngineVersion`             | Required. The full version, as AWS returns it                                                                                          |
| `DeletionProtection`        | Required. Whether AWS refuses to delete the global database                                                                            |
| `DatabaseName`              | Fixed. The name of the database that Aurora creates                                                                                    |
| `StorageEncrypted`          | Fixed. Whether the storage is encrypted                                                                                                |
| `EngineLifecycleSupport`    | Fixed. `"open-source-rds-extended-support"`, which is the default and can cost extra, or `"open-source-rds-extended-support-disabled"` |
| `SourceDBClusterIdentifier` | Don't set it. AWS refuses it together with `EngineVersion`, so Notation can't make an existing cluster global                          |

**Changing `EngineVersion` upgrades every cluster in the global database at once.** This works for minor versions of Aurora PostgreSQL. Deploy can finish before the upgrade does. Make a major upgrade with another tool, then change your code to the new version.

Deploy doesn't switch to another primary cluster, and doesn't remove clusters. To destroy the global database, set `DeletionProtection` to `false` and deploy, remove its clusters with another tool with the primary last, then destroy it. AWS refuses to delete it otherwise.

## Blue/green deployment

A blue/green deployment makes a copy of a production database and keeps it in step. You can upgrade and test the copy, which AWS calls green, and then switch production to it:

```ts [infra/database.ts]
import { RDSBlueGreenDeployment } from "@notation/aws/resources/rds";

export const upgrade = new RDSBlueGreenDeployment("upgrade", {
  config: {
    BlueGreenDeploymentName: "shop-postgres-17",
    Source: "arn:aws:rds:eu-west-1:123456789012:db:shop",
    TargetEngineVersion: "17.4",
    TargetDBParameterGroupName: "shop-postgres-17",
  },
});
```

**Deploy never switches production to the copy.** Do this yourself in the AWS console when the copy is ready.

| Parameter                                                    | Description                                                                         |
| :----------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| `BlueGreenDeploymentName`                                    | Required. 1 to 60 letters, digits and single hyphens, starting with a letter        |
| `Source`                                                     | Required. The ARN of the DB instance, DB cluster or global database                 |
| `TargetEngineVersion`                                        | The engine version of the copy                                                      |
| `TargetDBParameterGroupName`                                 | The parameter group of the databases in the copy                                    |
| `TargetDBClusterParameterGroupName`                          | The parameter group of the copied Aurora cluster                                    |
| `TargetDBInstanceClass`                                      | The instance class of the copy, such as `"db.m7g.large"`. Not for Aurora            |
| `TargetStorageType`, `TargetIops`, `TargetStorageThroughput` | The storage of the copy                                                             |
| `TargetAllocatedStorage`                                     | The storage of the copy in GiB, at least 1.2 times the storage in use               |
| `UpgradeTargetStorageConfig`                                 | Whether to move the copy to the preferred storage file system                       |
| `TargetResourceConfigurations`                               | Up to 20 entries with a `SourceArn` and the `TargetKmsKeyId` that encrypts its copy |

All parameters are fixed. Deploy only checks that the deployment still exists, and doesn't manage its tags.

**Destroying the deployment deletes neither the production database nor the copy.** AWS bills the copy until you delete it yourself. After a switch, the old production database stays too, and is billed as well. The old cluster of an Aurora database is read-only until you destroy the deployment, and can accept writes afterwards.

## Branch

A branch is a copy of an Aurora cluster that has its own endpoint, for example to try a migration. Branches are in preview for Aurora PostgreSQL 17 and later, in `us-east-2`, `eu-central-1` and `ap-south-1`:

```ts [infra/database.ts]
import { RDSBranch } from "@notation/aws/resources/rds";

export const migration = new RDSBranch("migration", {
  config: {
    DBClusterIdentifier: "shop",
    BranchName: "try-migration",
    TtlSeconds: 604800, // <- 7 days
    ScalingConfiguration: { MaxCapacity: 4, SecondsUntilAutoPause: 300 },
  },
});
```

**A branch expires, and AWS then deletes it with its data.** If the class is still in your code, the next deploy creates a new copy of the cluster.

| Parameter              | Description                                                                                                                                                         |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DBClusterIdentifier`  | Required, fixed. The cluster to copy                                                                                                                                |
| `BranchName`           | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                                                                                        |
| `SourceBranchName`     | Fixed. Another branch to copy instead of the cluster. It can't be a copy of a branch itself. Leave out `TtlSeconds`, because the new branch expires with its source |
| `TtlSeconds`           | Fixed. How long the branch lives, from `3600` to `7776000`. Defaults to `86400`, which is a day                                                                     |
| `ScalingConfiguration` | Fixed. `MaxCapacity` is up to 64 Aurora capacity units. `SecondsUntilAutoPause` is how long an idle branch waits before it pauses                                   |

The outputs are `BranchArn`, `Endpoint`, `Port` and `BranchExpiryTime`.

**Destroying a branch deletes its database.** The cluster stays as it is. Delete the branches that were made from a branch first.

## Event subscription

This sends a message to an SNS topic when a database fails or fails over:

```ts [infra/alerts.ts]
import { RDSEventSubscription } from "@notation/aws/resources/rds";

export const failures = new RDSEventSubscription("failures", {
  config: {
    SubscriptionName: "shop-failures",
    SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
    SourceType: "db-instance",
    EventCategories: ["failure", "failover"],
    Enabled: true,
  },
});
```

| Parameter          | Description                                                                                                     |
| :----------------- | :-------------------------------------------------------------------------------------------------------------- |
| `SubscriptionName` | Required and fixed. Less than 255 characters, without capital letters                                           |
| `SnsTopicArn`      | Required. A standard topic, not a FIFO topic. Its policy must let RDS publish to it                             |
| `EventCategories`  | Required. The kinds of events, which depend on `SourceType`                                                     |
| `Enabled`          | Required. Whether RDS sends the events                                                                          |
| `SourceType`       | The kind of resource, such as `"db-instance"` or `"db-cluster"`. Can't be removed from your code once it is set |
| `SourceIds`        | Fixed. The names of the resources. Needs a `SourceType`. Without it, RDS sends the events of all resources      |

RDS can send events late, in another order or not at all, so don't rely on them alone. Deploy fails if the topic is missing or RDS can't publish to it. Destroying the subscription only stops the messages.

## Permissions

Deploy needs these permissions of `rds`, and `ListTagsForResource`, `AddTagsToResource` and `RemoveTagsFromResource` for the tags:

| Class                    | Permissions                                                                                                      |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------- |
| `RDSDBSubnetGroup`       | `CreateDBSubnetGroup`, `DescribeDBSubnetGroups`, `ModifyDBSubnetGroup`, `DeleteDBSubnetGroup`                    |
| `RDSDBProxy`             | `CreateDBProxy`, `DescribeDBProxies`, `ModifyDBProxy`, `DeleteDBProxy`, and `iam:PassRole` for `RoleArn`         |
| `RDSDBProxyEndpoint`     | `CreateDBProxyEndpoint`, `DescribeDBProxyEndpoints`, `ModifyDBProxyEndpoint`, `DeleteDBProxyEndpoint`            |
| `RDSDBClusterEndpoint`   | `CreateDBClusterEndpoint`, `DescribeDBClusterEndpoints`, `ModifyDBClusterEndpoint`, `DeleteDBClusterEndpoint`    |
| `RDSDBShardGroup`        | `CreateDBShardGroup`, `DescribeDBShardGroups`, `ModifyDBShardGroup`, `DeleteDBShardGroup`                        |
| `RDSGlobalCluster`       | `CreateGlobalCluster`, `DescribeGlobalClusters`, `ModifyGlobalCluster`, `DeleteGlobalCluster`                    |
| `RDSBlueGreenDeployment` | `CreateBlueGreenDeployment`, `DescribeBlueGreenDeployments`, `DeleteBlueGreenDeployment`, and those listed below |
| `RDSBranch`              | `CreateBranch`, `DescribeBranches`, `DeleteBranch`                                                               |
| `RDSEventSubscription`   | `CreateEventSubscription`, `DescribeEventSubscriptions`, `ModifyEventSubscription`, `DeleteEventSubscription`    |

AWS creates and deletes databases for a blue/green deployment with your permissions:

- **For RDS**, allow `CreateDBInstanceReadReplica`, `DeleteDBInstance` and `PromoteReadReplica`.
- **For Aurora**, allow `CreateDBCluster`, `CreateDBInstance`, `CreateDBClusterEndpoint`, `DeleteDBCluster`, `DeleteDBInstance`, `DeleteDBClusterEndpoint` and `PromoteReadReplicaDBCluster`. A global database also needs `CreateGlobalCluster`, `DeleteGlobalCluster` and `RemoveFromGlobalCluster`.
- **For both**, allow `AddTagsToResource` and `iam:PassRole`.
