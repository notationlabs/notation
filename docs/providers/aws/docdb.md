# Amazon DocumentDB

Amazon DocumentDB is a database that works with MongoDB drivers. The data is in a cluster, and instances in the cluster run the queries. An elastic cluster has shards in place of instances.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

`DocDBCluster` and `DocDBInstance` were tested on AWS, without log exports and Performance Insights.

| Class                                                      | Manages                                  | Status       |
| :--------------------------------------------------------- | :--------------------------------------- | :----------- |
| [`DocDBSubnetGroup`](#subnet-group)                        | The subnets that a cluster can use       | **Untested** |
| [`DocDBCluster`](#cluster)                                 | The data of a database, and its settings | Tested |
| [`DocDBInstance`](#instance)                               | A server in a cluster                    | Tested |
| [`DocDBClusterParameterGroup`](#parameter-group)           | The engine's settings for clusters       | **Untested** |
| [`DocDBClusterSnapshot`](#cluster-snapshot)                | A backup of a cluster                    | **Untested** |
| [`DocDBEventSubscription`](#event-subscription)            | Messages to an SNS topic                 | **Untested** |
| [`DocDBElasticClusterSnapshot`](#elastic-cluster-snapshot) | A backup of an elastic cluster           | **Untested** |
| [`DocDBElasticCluster`](#elastic-cluster)                  | A database with shards                   | **Untested** |

DocumentDB is an [optional service](./overview.md#optional-services), so install its package first. Elastic clusters have a package of their own:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-docdb")
@pm.add("@notation/blueprints-aws-docdb-elastic")
```

Notation doesn't manage global clusters. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from `@notation/aws/resources/docdb`, and `DocDBElasticCluster` and `DocDBElasticClusterSnapshot` from `@notation/aws/resources/docdb-elastic`.

- **Names are in lowercase and can't change.** DocumentDB, Neptune and RDS share the names in an account and region, so a name that one of them uses is taken. Deploy refuses to take over an existing resource.
- **`Tags` is an object**, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Subnet group

A subnet group needs subnets of one VPC in at least two Availability Zones:

```ts [infra/database.ts]
import { deployment } from "@notation/core";
import { DocDBSubnetGroup } from "@notation/aws/resources/docdb";

const { app, stage } = deployment();

export const subnets = new DocDBSubnetGroup("docdb:subnets", {
  config: {
    DBSubnetGroupName: `${app}-${stage}-docdb`,
    DBSubnetGroupDescription: "Private subnets",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
  },
});
```

Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS. AWS refuses to remove a subnet, or to delete a group, that is in use.

## Cluster

A cluster holds the data. It has no instances at first, so declare an [instance](#instance) too:

```ts [infra/database.ts]
import { DocDBCluster } from "@notation/aws/resources/docdb";

export const shop = new DocDBCluster("docdb:shop", {
  config: {
    DBClusterIdentifier: "shop",
    Engine: "docdb",
    EngineVersion: "5.0.0",
    DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
    VpcSecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    MasterUsername: "shop",
    ManageMasterUserPassword: true,
    StorageEncrypted: true,
    BackupRetentionPeriod: 7,
    DeletionProtection: true,
  },
});
```

The outputs are `DBClusterArn`, `Endpoint` and `ReaderEndpoint`. With `ManageMasterUserPassword`, AWS makes the password and keeps it in Secrets Manager. You can set `MasterUserPassword` instead, which Notation treats as a secret.

**A delete loses the data and the automatic backups, and doesn't make a final snapshot.** AWS keeps manual snapshots, so make a [cluster snapshot](#cluster-snapshot) first if you need the data. To destroy a cluster:

1. Set `DeletionProtection` to `false` and deploy. AWS refuses to delete a protected cluster.
2. Delete its instances, and start the cluster if it's stopped.
3. If the cluster belongs to a global cluster, remove it from there.

These settings can't change: `DBClusterIdentifier`, `Engine`, `AvailabilityZones`, `DBSubnetGroupName`, `MasterUsername`, `StorageEncrypted`, `KmsKeyId`, `EnableCloudwatchLogsExports` and `GlobalClusterIdentifier`.

- **Deploy makes the other changes at once**, and doesn't wait for the maintenance window. It also applies changes that were waiting for the window. A new `EngineVersion` can interrupt the cluster. Deploy can't make an upgrade to another major version.
- Use the full `EngineVersion`, such as `5.0.0`. For a shorter one, AWS picks the rest, and each deploy can plan the same change.
- Deploy refuses to remove a setting that you have set, because AWS doesn't say what an update then does. Give it another value instead.
- Deploy doesn't notice if someone changes the password, `ManageMasterUserPassword`, `MasterUserSecretKmsKeyId` or `VpcSecurityGroupIds` in AWS.
- Set `MasterUserSecretKmsKeyId` only when you need it. AWS can't change the key of a secret that exists, and doesn't say whether it accepts the same key again in a later update.

Notation can't restore a cluster from a snapshot.

## Instance

The first instance of a cluster handles the writes, and the others are replicas:

```ts [infra/database.ts]
import { DocDBInstance } from "@notation/aws/resources/docdb";

export const writer = new DocDBInstance("docdb:writer", {
  config: {
    DBInstanceIdentifier: `${app}-${stage}-docdb-1`,
    DBClusterIdentifier: shop.outputRef("DBClusterIdentifier"),
    DBInstanceClass: "db.r6g.large",
    Engine: "docdb",
    PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
    PromotionTier: 1,
    CopyTagsToSnapshot: true,
    CACertificateIdentifier: "rds-ca-rsa2048-g1",
    EnablePerformanceInsights: true,
    PerformanceInsightsKMSKeyId:
      "arn:aws:kms:eu-west-1:123456789012:key/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
  },
});
```

**Deploy makes changes at once**, and doesn't wait for the maintenance window. It also applies changes that were waiting for the window. A change such as a new `DBInstanceClass` interrupts the instance.

`Engine`, `DBClusterIdentifier` and `AvailabilityZone` can't change. Use the ARN of the key in `PerformanceInsightsKMSKeyId`. The key is required, and AWS doesn't document whether it accepts one while `EnablePerformanceInsights` is `false`.

A delete removes the server. The data stays in the cluster, but without an instance nothing can read it. Start a stopped cluster before you delete an instance.

## Parameter group

A parameter group has settings of the engine, such as whether clients must use TLS:

```ts [infra/database.ts]
import { DocDBClusterParameterGroup } from "@notation/aws/resources/docdb";

export const settings = new DocDBClusterParameterGroup("docdb:settings", {
  config: {
    DBClusterParameterGroupName: "shop-5-0",
    DBParameterGroupFamily: "docdb5.0",
    Description: "Settings of the shop",
    Parameters: [
      { ParameterName: "tls", ParameterValue: "enabled" },
      { ParameterName: "audit_logs", ParameterValue: "enabled" },
    ],
  },
});
```

Pass the name to the cluster, as `DBClusterParameterGroupName: settings.outputRef("DBClusterParameterGroupName")`.

- **Deploy manages every parameter of the group.** It resets a parameter that isn't in your code, also one that someone else set.
- **A change reaches every cluster that uses the group.** A dynamic parameter changes at once. A static one, such as `tls`, waits until you reboot the instances, because deploy never does. Set `ApplyMethod` of a parameter to `"pending-reboot"` to also keep a dynamic one for the next reboot.
- **The values are visible in the state and in plans**, so don't put a secret in them.
- The name, `DBParameterGroupFamily` and `Description` can't change. Declare another group, move the cluster to it, and remove the old group in a later deploy. DocumentDB refuses to delete a group that is in use.

## Cluster snapshot

This makes a backup of a cluster when you deploy it for the first time:

```ts [infra/database.ts]
import { DocDBClusterSnapshot } from "@notation/aws/resources/docdb";

export const beforeUpgrade = new DocDBClusterSnapshot("docdb:before-upgrade", {
  config: {
    DBClusterSnapshotIdentifier: `${app}-${stage}-before-upgrade`,
    DBClusterIdentifier: shop.outputRef("DBClusterIdentifier"),
  },
});
```

**If you remove the snapshot from your code, deploy deletes the backup.** Later deploys don't update it, so declare another snapshot for a newer backup. Only `Tags` can change.

Notation can't copy a snapshot or share it with another account.

## Event subscription

An event subscription sends DocumentDB's events to an SNS topic, such as a failover of a cluster:

```ts [infra/database.ts]
import { DocDBEventSubscription } from "@notation/aws/resources/docdb";

export const events = new DocDBEventSubscription("docdb:events", {
  config: {
    SubscriptionName: `${app}-${stage}-docdb`,
    SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
    SourceType: "db-cluster",
    SourceIds: ["shop"],
    EventCategories: ["failover", "failure"],
    Enabled: true,
  },
});
```

Without `EventCategories`, AWS sends every category. Without `SourceIds`, it sends the events of every source of the type.

**The name and `SourceIds` can't change.** Declare another subscription for other sources. Deploy doesn't notice if someone changes the sources in AWS. The other settings can change, but deploy refuses to remove `SourceType`, `EventCategories` or `Enabled`, because AWS doesn't say how. A deploy fails if DocumentDB can't publish to the topic, or if the topic is gone.

## Elastic cluster

An elastic cluster divides its data over shards, and each shard has its own instances:

```ts [infra/database.ts]
import { DocDBElasticCluster } from "@notation/aws/resources/docdb-elastic";

export const catalog = new DocDBElasticCluster("docdb:catalog", {
  config: {
    ClusterName: "catalog",
    AuthType: "SECRET_ARN",
    AdminUserName: "shopadmin",
    AdminUserPassword:
      "arn:aws:secretsmanager:eu-west-1:123456789012:secret:catalog-AbCdEf", // ← the ARN of a secret
    ShardCapacity: 2, // ← vCPUs of each instance
    ShardCount: 1,
    ShardInstanceCount: 2,
    SubnetIds: ["subnet-0a1b2c3d", "subnet-4e5f6a7b"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    BackupRetentionPeriod: 7,
    PreferredBackupWindow: "02:00-03:00",
    PreferredMaintenanceWindow: "sun:04:00-sun:05:00",
  },
});
```

**Destroying an elastic cluster deletes its data and its automatic snapshots.** AWS takes no final snapshot. To keep the data, first deploy an [elastic cluster snapshot](#elastic-cluster-snapshot), and keep it. Notation can't create a cluster from a snapshot.

- With `AuthType: "PLAIN_TEXT"`, `AdminUserPassword` is the password itself. Notation treats it as a secret in both cases. Deploy can't see it if someone changes the password in AWS.
- `ClusterName`, `AdminUserName` and `KmsKeyId` can't change. The name is in lowercase.
- Most settings are required, so that deploy can compare them with AWS.
- AWS refuses to change or delete a stopped cluster, so start it first.
- The output `ClusterArn` is the ARN that a snapshot needs.

## Elastic cluster snapshot

A snapshot of an elastic cluster works the same way, but takes the ARN of the cluster:

```ts [infra/database.ts]
import { DocDBElasticClusterSnapshot } from "@notation/aws/resources/docdb-elastic";

export const elasticBackup = new DocDBElasticClusterSnapshot("docdb:elastic", {
  config: {
    SnapshotName: `${app}-${stage}-before-upgrade`,
    ClusterArn:
      "arn:aws:docdb-elastic:eu-west-1:123456789012:cluster/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
  },
});
```

AWS assigns the output `SnapshotArn`. The source cluster must be active.

## Permissions

DocumentDB uses the permissions of `rds`, except for elastic clusters:

| Resource                 | Permissions                                                                                                                                                                                                                                                                                                                        |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subnet group             | `rds:CreateDBSubnetGroup`, `rds:DescribeDBSubnetGroups`, `rds:ModifyDBSubnetGroup`, `rds:DeleteDBSubnetGroup`                                                                                                                                                                                                                      |
| Cluster                  | `rds:CreateDBCluster`, `rds:DescribeDBClusters`, `rds:ModifyDBCluster`, `rds:DeleteDBCluster`                                                                                                                                                                                                                                      |
| Instance                 | `rds:CreateDBInstance`, `rds:DescribeDBInstances`, `rds:ModifyDBInstance`, `rds:DeleteDBInstance`                                                                                                                                                                                                                                  |
| Parameter group          | `rds:CreateDBClusterParameterGroup`, `rds:DescribeDBClusterParameterGroups`, `rds:DescribeDBClusterParameters`, `rds:ModifyDBClusterParameterGroup`, `rds:ResetDBClusterParameterGroup`, `rds:DeleteDBClusterParameterGroup`                                                                                                       |
| Cluster snapshot         | `rds:CreateDBClusterSnapshot`, `rds:DescribeDBClusterSnapshots`, `rds:DeleteDBClusterSnapshot`                                                                                                                                                                                                                                     |
| Event subscription       | `rds:CreateEventSubscription`, `rds:DescribeEventSubscriptions`, `rds:ModifyEventSubscription`, `rds:DeleteEventSubscription`                                                                                                                                                                                                      |
| Tags of these resources  | `rds:ListTagsForResource`, `rds:AddTagsToResource`, `rds:RemoveTagsFromResource`                                                                                                                                                                                                                                                   |
| Elastic cluster snapshot | `docdb-elastic:CreateClusterSnapshot`, `docdb-elastic:GetClusterSnapshot`, `docdb-elastic:DeleteClusterSnapshot`, `docdb-elastic:ListTagsForResource`, `docdb-elastic:TagResource`, `docdb-elastic:UntagResource`                                                                                                                  |
| Elastic cluster          | `docdb-elastic:CreateCluster`, `docdb-elastic:GetCluster`, `docdb-elastic:UpdateCluster`, `docdb-elastic:DeleteCluster`, `docdb-elastic:ListTagsForResource`, `docdb-elastic:TagResource`, `docdb-elastic:UntagResource`. For your own KMS key, also `kms:CreateGrant`, `kms:DescribeKey`, `kms:Decrypt` and `kms:GenerateDataKey` |
