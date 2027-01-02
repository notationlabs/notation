# Amazon Neptune

Amazon Neptune is a graph database. The data is in a cluster, and instances in the cluster run the queries. Neptune Analytics is a separate service that keeps a graph in memory.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

`NeptuneDBCluster` and `NeptuneDBInstance` were tested on AWS with a provisioned instance. A serverless one is untested.

| Class                                                             | Manages                                           | Status       |
| :---------------------------------------------------------------- | :------------------------------------------------ | :----------- |
| [`NeptuneDBSubnetGroup`](#subnet-group)                           | The subnets that a cluster can use                | **Untested** |
| [`NeptuneDBCluster`](#cluster)                                    | The data of a graph, and its settings             | Tested       |
| [`NeptuneDBInstance`](#instance)                                  | A server in a cluster                             | Tested       |
| [`NeptuneDBClusterParameterGroup`](#parameter-groups)             | The engine's settings for a whole cluster         | **Untested** |
| [`NeptuneDBParameterGroup`](#parameter-groups)                    | The engine's settings for instances               | **Untested** |
| [`NeptuneDBClusterEndpoint`](#cluster-endpoint)                   | An address for some of the instances in a cluster | **Untested** |
| [`NeptuneDBClusterSnapshot`](#cluster-snapshot)                   | A backup of a cluster                             | **Untested** |
| [`NeptuneGlobalCluster`](#global-cluster)                         | A database with clusters in several regions       | **Untested** |
| [`NeptuneEventSubscription`](#event-subscription)                 | Messages to an SNS topic                          | **Untested** |
| [`NeptuneAnalyticsPrivateGraphEndpoint`](#private-graph-endpoint) | Access from a VPC to a Neptune Analytics graph    | **Untested** |
| [`NeptuneAnalyticsGraphSnapshot`](#graph-snapshot)                | A backup of a Neptune Analytics graph             | **Untested** |

Neptune is an [optional service](./overview.md#optional-services), so install its package first. Neptune Analytics has a package of its own:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-neptune")
@pm.add("@notation/blueprints-aws-neptune-graph")
```

Notation doesn't manage the graphs of Neptune Analytics. Create them outside Notation and use their IDs in your code.

## What the resources have in common

Import the classes from `@notation/aws/resources/neptune`, and the classes that start with `NeptuneAnalytics` from `@notation/aws/resources/neptune-graph`.

- **Names are in lowercase and can't change.** Neptune, DocumentDB and RDS share the names in an account and region, so a name that one of them uses is taken. Deploy refuses to take over an existing resource.
- **`Tags` is an object**, such as `{ team: "search" }`. Deploy removes a tag that isn't in your code. Private graph endpoints have no tags.

## Subnet group

A subnet group needs subnets of one VPC in at least two Availability Zones:

```ts [infra/graph.ts]
import { deployment } from "@notation/core";
import { NeptuneDBSubnetGroup } from "@notation/aws/resources/neptune";

const { app, stage } = deployment();

export const subnets = new NeptuneDBSubnetGroup("neptune:subnets", {
  config: {
    DBSubnetGroupName: `${app}-${stage}-neptune`,
    DBSubnetGroupDescription: "Private subnets",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
  },
});
```

Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS. Neptune refuses to remove a subnet that an instance uses.

## Cluster

A cluster has the data. It has no instances at first, so declare an [instance](#instance) too:

```ts [infra/graph.ts]
import { NeptuneDBCluster } from "@notation/aws/resources/neptune";

export const social = new NeptuneDBCluster("neptune:social", {
  config: {
    DBClusterIdentifier: "social",
    Engine: "neptune",
    EngineVersion: "1.4.5.1",
    DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
    VpcSecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    EnableIAMDatabaseAuthentication: true,
    StorageEncrypted: true,
    BackupRetentionPeriod: 7,
    DeletionProtection: true,
    FinalDBSnapshotIdentifier: "social-final",
  },
});
```

The outputs are `Endpoint`, which is the address of the writer, `ReaderEndpoint`, `DBClusterArn` and `DbClusterResourceId`. A cluster has no password. With `EnableIAMDatabaseAuthentication`, clients sign their requests with IAM. Without it, any client that the security groups let in can use the data.

These settings can't change: `DBClusterIdentifier`, `Engine`, `DBSubnetGroupName`, `AvailabilityZones`, `StorageEncrypted`, `KmsKeyId` and `GlobalClusterIdentifier`. The others can:

| Parameter                                        | Description                                                                                                                         |
| :----------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| `EngineVersion`                                  | A change interrupts the database. Neptune can't go back to an earlier version, so a later patch of the same release counts as equal |
| `AllowMajorVersionUpgrade`                       | Must be `true` while `EngineVersion` changes to another major version                                                               |
| `DBInstanceParameterGroupName`                   | The parameter group that all instances get with that upgrade. Deploy ignores it at any other time                                   |
| `DBClusterParameterGroupName`                    | The [parameter group](#parameter-groups) of the cluster                                                                             |
| `Port`                                           | Neptune uses `8182` by default. Clients must use the new port after a change                                                        |
| `VpcSecurityGroupIds`, `NetworkType`             | Who can connect, and whether with `"IPV4"` or `"DUAL"`                                                                              |
| `EnableIAMDatabaseAuthentication`                | Whether clients have to sign their requests                                                                                         |
| `StorageType`                                    | `"standard"`, or `"iopt1"` with a fixed price for I/O                                                                               |
| `BackupRetentionPeriod`, `PreferredBackupWindow` | The days that Neptune keeps automated backups, from 1 to 35, and when it makes them, in UTC                                         |
| `PreferredMaintenanceWindow`                     | In UTC and in lowercase, such as `"sun:04:30-sun:05:30"`                                                                            |
| `ServerlessV2ScalingConfiguration`               | `MinCapacity` and `MaxCapacity` of each instance whose class is `db.serverless`                                                     |
| `EnableCloudwatchLogsExports`                    | `"audit"`, `"slowquery"` or both. An empty list exports none                                                                        |
| `CopyTagsToSnapshot`                             | Whether snapshots get the tags of the cluster                                                                                       |

- **Deploy makes changes at once**, and doesn't wait for the maintenance window.
- Deploy refuses to remove a setting that you have set, because AWS doesn't say what the cluster then does. Give it another value instead.

Notation can't restore a cluster from a snapshot, or make one that replicates another cluster outside a global cluster. It also can't set the key for Transparent Data Encryption, because the key comes with a password that could end up in the state.

### Delete a cluster

Every cluster needs `DeletionProtection`, and either `FinalDBSnapshotIdentifier` or `SkipFinalSnapshot: true`. They decide what happens to the data:

1. Set `DeletionProtection` to `false` and deploy. Until then, neither deploy nor destroy deletes the cluster.
2. Remove its instances and its other resources from your code, or run `notation destroy`. If the cluster is part of a global cluster, remove it from there in AWS first. Start the cluster if it's stopped.
3. Neptune takes the final snapshot. **With `SkipFinalSnapshot: true`, the data is lost.** The automated backups are lost in both cases.

Neptune deletes nothing if a snapshot already has the name. Set `FinalDBSnapshotIdentifier` to a new name and deploy, then delete the cluster again.

**Notation never changes or deletes a cluster that it didn't create**, also if someone deleted yours and made another one with the same name.

## Instance

The first instance of a cluster handles the writes, and the others are replicas:

```ts [infra/graph.ts]
import { NeptuneDBInstance } from "@notation/aws/resources/neptune";

export const writer = new NeptuneDBInstance("neptune:writer", {
  config: {
    DBInstanceIdentifier: "social-1",
    DBClusterIdentifier: social.outputRef("DBClusterIdentifier"),
    Engine: "neptune",
    DBInstanceClass: "db.r6g.large",
    PromotionTier: 1,
  },
});
```

The outputs are `Endpoint`, an object with the `Address` and the `Port`, `DBInstanceArn` and `DbiResourceId`. An instance costs money also while nobody uses it.

`DBInstanceIdentifier`, `DBClusterIdentifier`, `Engine` and `AvailabilityZone` can't change. To change one, declare another instance, deploy, and then remove the old one. The data stays in the cluster.

- **Deploy makes changes at once.** A new `DBInstanceClass` interrupts the instance.
- **An instance has no public address** unless you set `PubliclyAccessible` to `true`. Deploy makes an instance private again if someone opened it in AWS.
- `DBParameterGroupName` is the [parameter group](#parameter-groups) of the instance. Reboot the instance after a change.
- Set `MonitoringInterval` and `MonitoringRoleArn` together for Enhanced Monitoring. An interval of `0` turns it off.
- You can also change `PreferredMaintenanceWindow`, `AutoMinorVersionUpgrade`, `CopyTagsToSnapshot` and `PromotionTier`, the order in which replicas become the writer.

The cluster decides the network, the port, the backups, the encryption and the version, so an instance has no settings for them. Notation leaves out the `DeletionProtection` of an instance, because AWS's documentation disagrees on whether Neptune supports it.

**A delete removes the server, and the data stays in the cluster.** Without an instance, nothing can read the data. The `DeletionProtection` of the cluster doesn't protect its instances.

## Parameter groups

A parameter group has settings of the engine, such as the timeout of a query. `NeptuneDBClusterParameterGroup` is for a whole cluster, and `NeptuneDBParameterGroup` for instances:

```ts [infra/graph.ts]
import { NeptuneDBClusterParameterGroup } from "@notation/aws/resources/neptune";

export const settings = new NeptuneDBClusterParameterGroup("neptune:settings", {
  config: {
    DBClusterParameterGroupName: "social-1-4",
    DBParameterGroupFamily: "neptune1.4",
    Description: "Settings of the social graph",
    Parameters: [
      { ParameterName: "neptune_enable_audit_log", ParameterValue: "1" },
    ],
  },
});
```

`NeptuneDBParameterGroup` takes `DBParameterGroupName` in place of `DBClusterParameterGroupName`. Pass the name to the cluster or the instance.

- **Deploy manages every parameter of the group.** It resets a parameter that isn't in your code, also one that someone else set.
- **A change reaches everything that uses the group.** A dynamic parameter changes at once. A static one waits until you reboot the instances, because deploy never does. All parameters of an instance's group are static. Set `ApplyMethod` of a parameter to `"pending-reboot"` to also keep a dynamic one for the next reboot.
- **The values are visible in the state and in plans**, so don't put a secret in them.
- The name, `DBParameterGroupFamily` and `Description` can't change. Declare another group, move the cluster or the instances to it, and remove the old group in a later deploy. Neptune refuses to delete a group that is in use.

AWS advises to wait at least five minutes after you create a group before you create the first cluster or instance with it. Deploy doesn't wait, so declare the group in an earlier deploy if its parameters matter for the first start.

## Cluster endpoint

A custom endpoint sends connections to the instances that you choose, such as a large replica for reports:

```ts [infra/graph.ts]
import { NeptuneDBClusterEndpoint } from "@notation/aws/resources/neptune";

export const reports = new NeptuneDBClusterEndpoint("neptune:reports", {
  config: {
    DBClusterEndpointIdentifier: `${app}-${stage}-reports`,
    DBClusterIdentifier: social.outputRef("DBClusterIdentifier"),
    CustomEndpointType: "READER",
    StaticMembers: ["social-replica-3"],
  },
});
```

`CustomEndpointType` is `"READER"`, `"WRITER"` or `"ANY"`. Use one of these lists:

- `StaticMembers` names the instances of the endpoint. New instances don't join it.
- `ExcludedMembers` names the instances to leave out. Every other instance joins it, also a new one.

Clients can't connect through the endpoint while a change is made. When you remove a list from your code, deploy sends an empty list. If each later deploy plans the same change, AWS has kept the old list.

## Cluster snapshot

This makes a backup of a cluster when you deploy it for the first time:

```ts [infra/graph.ts]
import { NeptuneDBClusterSnapshot } from "@notation/aws/resources/neptune";

export const beforeImport = new NeptuneDBClusterSnapshot(
  "neptune:before-import",
  {
    config: {
      DBClusterSnapshotIdentifier: `${app}-${stage}-before-import`,
      DBClusterIdentifier: "social",
    },
  },
);
```

**If you remove the snapshot from your code, deploy deletes the backup.** Later deploys don't update it, so declare another snapshot for a newer backup. Only `Tags` can change.

Notation can't copy a snapshot or share it with another account.

## Global cluster

A global cluster has a primary cluster in one region and copies in others:

```ts [infra/graph.ts]
import { NeptuneGlobalCluster } from "@notation/aws/resources/neptune";

export const world = new NeptuneGlobalCluster("neptune:global", {
  config: {
    GlobalClusterIdentifier: `${app}-${stage}-social`,
    Engine: "neptune",
    EngineVersion: "1.3.2.1",
    StorageEncrypted: true,
    DeletionProtection: true,
  },
});
```

This global cluster starts empty. Set `GlobalClusterIdentifier` of a new [cluster](#cluster) to its name, and the cluster joins it. Or set `SourceDBClusterIdentifier` to the ARN of an existing cluster, which then becomes the primary.

**A change of `EngineVersion` interrupts the database, and can wait for the next maintenance window.** Until then, each deploy can plan the same change. Deploy can't make an upgrade to another major version. Only `EngineVersion`, `DeletionProtection` and `Tags` can change.

Before you delete a global cluster, deploy it with `DeletionProtection: false`, and remove its regional clusters in AWS. The regional clusters keep the data.

## Event subscription

An event subscription sends Neptune's events to an SNS topic, such as a failover of a cluster:

```ts [infra/graph.ts]
import { NeptuneEventSubscription } from "@notation/aws/resources/neptune";

export const events = new NeptuneEventSubscription("neptune:events", {
  config: {
    CustSubscriptionId: `${app}-${stage}-neptune`,
    SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
    SourceType: "db-cluster",
    SourceIdsList: ["social"],
    EventCategoriesList: ["failover", "failure"],
    Enabled: true,
  },
});
```

Without `EventCategoriesList`, AWS sends every category. Without `SourceIdsList`, it sends the events of every source of the type.

**The name and `SourceIdsList` can't change.** Declare another subscription for other sources. Deploy doesn't notice if someone changes the sources in AWS. The other settings can change, but deploy refuses to remove `SourceType`, `EventCategoriesList` or `Enabled`, because AWS doesn't say how. A deploy fails if Neptune can't publish to the topic, or if the topic is gone.

## Private graph endpoint

A private graph endpoint lets a VPC reach a Neptune Analytics graph without the internet:

```ts [infra/graph.ts]
import { NeptuneAnalyticsPrivateGraphEndpoint } from "@notation/aws/resources/neptune-graph";

export const graphAccess = new NeptuneAnalyticsPrivateGraphEndpoint(
  "neptune:graph-access",
  {
    config: {
      GraphIdentifier: "g-1a2b3c4d5e",
      VpcId: "vpc-0a1b2c3d4e5f60001",
      SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
      VpcSecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    },
  },
);
```

**None of its settings can change.** To change one, remove the endpoint and deploy, then declare it again. Deploy only checks that the endpoint still exists, and not whether its settings differ from your code. Delete the endpoint before its graph.

## Graph snapshot

This makes a backup of a Neptune Analytics graph when you deploy it:

```ts [infra/graph.ts]
import { NeptuneAnalyticsGraphSnapshot } from "@notation/aws/resources/neptune-graph";

export const graphBackup = new NeptuneAnalyticsGraphSnapshot("graph:backup", {
  config: {
    GraphSnapshotName: "recommendations-before-upgrade",
    SourceGraphId: "g-abcdefghij",
  },
});
```

The graph must have provisioned capacity. Only `Tags` can change. For a new backup, declare another snapshot. **Destroying the snapshot deletes the backup.** The graph stays.

## Permissions

Neptune uses the permissions of `rds`, and Neptune Analytics those of `neptune-graph`:

| Resource                | Permissions                                                                                                                                                                                                                  |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subnet group            | `rds:CreateDBSubnetGroup`, `rds:DescribeDBSubnetGroups`, `rds:ModifyDBSubnetGroup`, `rds:DeleteDBSubnetGroup`                                                                                                                |
| Cluster                 | `rds:CreateDBCluster`, `rds:DescribeDBClusters`, `rds:ModifyDBCluster`, `rds:DeleteDBCluster`. A final snapshot also needs `rds:CreateDBClusterSnapshot`                                                                     |
| Instance                | `rds:CreateDBInstance`, `rds:DescribeDBInstances`, `rds:ModifyDBInstance`, `rds:DeleteDBInstance`, and `iam:PassRole` for `MonitoringRoleArn`                                                                                |
| Cluster parameter group | `rds:CreateDBClusterParameterGroup`, `rds:DescribeDBClusterParameterGroups`, `rds:DescribeDBClusterParameters`, `rds:ModifyDBClusterParameterGroup`, `rds:ResetDBClusterParameterGroup`, `rds:DeleteDBClusterParameterGroup` |
| Parameter group         | `rds:CreateDBParameterGroup`, `rds:DescribeDBParameterGroups`, `rds:DescribeDBParameters`, `rds:ModifyDBParameterGroup`, `rds:ResetDBParameterGroup`, `rds:DeleteDBParameterGroup`                                           |
| Cluster endpoint        | `rds:CreateDBClusterEndpoint`, `rds:DescribeDBClusterEndpoints`, `rds:ModifyDBClusterEndpoint`, `rds:DeleteDBClusterEndpoint`                                                                                                |
| Cluster snapshot        | `rds:CreateDBClusterSnapshot`, `rds:DescribeDBClusterSnapshots`, `rds:DeleteDBClusterSnapshot`                                                                                                                               |
| Global cluster          | `rds:CreateGlobalCluster`, `rds:DescribeGlobalClusters`, `rds:ModifyGlobalCluster`, `rds:DeleteGlobalCluster`                                                                                                                |
| Event subscription      | `rds:CreateEventSubscription`, `rds:DescribeEventSubscriptions`, `rds:ModifyEventSubscription`, `rds:DeleteEventSubscription`                                                                                                |
| Tags of these resources | `rds:ListTagsForResource`, `rds:AddTagsToResource`, `rds:RemoveTagsFromResource`                                                                                                                                             |
| Private graph endpoint  | `neptune-graph:CreatePrivateGraphEndpoint`, `neptune-graph:GetPrivateGraphEndpoint`, `neptune-graph:DeletePrivateGraphEndpoint`                                                                                              |
| Graph snapshot          | `neptune-graph:CreateGraphSnapshot`, `neptune-graph:GetGraphSnapshot`, `neptune-graph:DeleteGraphSnapshot`, `neptune-graph:ListTagsForResource`, `neptune-graph:TagResource`, `neptune-graph:UntagResource`                  |

To create a private graph endpoint, deploy also needs `route53:AssociateVPCWithHostedZone`, and these permissions of `ec2`: `CreateVpcEndpoint`, `ModifyVpcEndpoint`, `DescribeVpcEndpoints`, `DescribeVpcs`, `DescribeVpcAttribute`, `DescribeSubnets`, `DescribeSecurityGroups` and `DescribeAvailabilityZones`.
