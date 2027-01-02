# Amazon Neptune

Amazon Neptune is a graph database. The data is in a cluster, and instances in the cluster run the queries. Neptune Analytics is a separate service that keeps a graph in memory.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`NeptuneDBSubnetGroup`](#subnet-group) | The subnets that a cluster can use | **Untested** |
| [`NeptuneDBClusterEndpoint`](#cluster-endpoint) | An address for some of the instances in a cluster | **Untested** |
| [`NeptuneDBClusterSnapshot`](#cluster-snapshot) | A backup of a cluster | **Untested** |
| [`NeptuneGlobalCluster`](#global-cluster) | A database with clusters in several regions | **Untested** |
| [`NeptuneEventSubscription`](#event-subscription) | Messages to an SNS topic | **Untested** |
| [`NeptuneAnalyticsPrivateGraphEndpoint`](#private-graph-endpoint) | Access from a VPC to a Neptune Analytics graph | **Untested** |
| [`NeptuneAnalyticsGraphSnapshot`](#graph-snapshot) | A backup of a Neptune Analytics graph | **Untested** |

Neptune is an [optional service](./overview.md#optional-services), so install its package first. Neptune Analytics has a package of its own:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-neptune")
@pm.add("@notation/blueprints-aws-neptune-graph")
```

Notation doesn't manage clusters, instances or graphs. Create them outside Notation and use their names, IDs or ARNs in your code.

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

## Cluster endpoint

A custom endpoint sends connections to the instances that you choose, such as a large replica for reports:

```ts [infra/graph.ts]
import { NeptuneDBClusterEndpoint } from "@notation/aws/resources/neptune";

export const reports = new NeptuneDBClusterEndpoint("neptune:reports", {
  config: {
    DBClusterEndpointIdentifier: `${app}-${stage}-reports`,
    DBClusterIdentifier: "social",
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

export const social = new NeptuneGlobalCluster("neptune:global", {
  config: {
    GlobalClusterIdentifier: `${app}-${stage}-social`,
    Engine: "neptune",
    EngineVersion: "1.3.2.1",
    StorageEncrypted: true,
    DeletionProtection: true,
  },
});
```

This global cluster starts empty. Add regional clusters to it outside Notation. Or set `SourceDBClusterIdentifier` to the ARN of an existing cluster, which then becomes the primary.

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

| Resource | Permissions |
| :--- | :--- |
| Subnet group | `rds:CreateDBSubnetGroup`, `rds:DescribeDBSubnetGroups`, `rds:ModifyDBSubnetGroup`, `rds:DeleteDBSubnetGroup` |
| Cluster endpoint | `rds:CreateDBClusterEndpoint`, `rds:DescribeDBClusterEndpoints`, `rds:ModifyDBClusterEndpoint`, `rds:DeleteDBClusterEndpoint` |
| Cluster snapshot | `rds:CreateDBClusterSnapshot`, `rds:DescribeDBClusterSnapshots`, `rds:DeleteDBClusterSnapshot` |
| Global cluster | `rds:CreateGlobalCluster`, `rds:DescribeGlobalClusters`, `rds:ModifyGlobalCluster`, `rds:DeleteGlobalCluster` |
| Event subscription | `rds:CreateEventSubscription`, `rds:DescribeEventSubscriptions`, `rds:ModifyEventSubscription`, `rds:DeleteEventSubscription` |
| Tags of these resources | `rds:ListTagsForResource`, `rds:AddTagsToResource`, `rds:RemoveTagsFromResource` |
| Private graph endpoint | `neptune-graph:CreatePrivateGraphEndpoint`, `neptune-graph:GetPrivateGraphEndpoint`, `neptune-graph:DeletePrivateGraphEndpoint` |
| Graph snapshot | `neptune-graph:CreateGraphSnapshot`, `neptune-graph:GetGraphSnapshot`, `neptune-graph:DeleteGraphSnapshot`, `neptune-graph:ListTagsForResource`, `neptune-graph:TagResource`, `neptune-graph:UntagResource` |

To create a private graph endpoint, deploy also needs `route53:AssociateVPCWithHostedZone`, and these permissions of `ec2`: `CreateVpcEndpoint`, `ModifyVpcEndpoint`, `DescribeVpcEndpoints`, `DescribeVpcs`, `DescribeVpcAttribute`, `DescribeSubnets`, `DescribeSecurityGroups` and `DescribeAvailabilityZones`.
