# Amazon DocumentDB

Amazon DocumentDB is a database that works with MongoDB drivers. The data is in a cluster, and instances in the cluster run the queries. An elastic cluster has shards in place of instances.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DocDBSubnetGroup`](#subnet-group) | The subnets that a cluster can use | **Untested** |
| [`DocDBInstance`](#instance) | A server in a cluster | **Untested** |
| [`DocDBClusterSnapshot`](#cluster-snapshot) | A backup of a cluster | **Untested** |
| [`DocDBElasticClusterSnapshot`](#elastic-cluster-snapshot) | A backup of an elastic cluster | **Untested** |

DocumentDB is an [optional service](./overview.md#optional-services), so install its package first. Elastic clusters have a package of their own:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-docdb")
@pm.add("@notation/blueprints-aws-docdb-elastic")
```

Notation doesn't manage clusters. Create them outside Notation and use their names or ARNs in your code.

## What the resources have in common

Import the classes from `@notation/aws/resources/docdb`, and `DocDBElasticClusterSnapshot` from `@notation/aws/resources/docdb-elastic`.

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

## Instance

The first instance of a cluster handles the writes, and the others are replicas:

```ts [infra/database.ts]
import { DocDBInstance } from "@notation/aws/resources/docdb";

export const writer = new DocDBInstance("docdb:writer", {
  config: {
    DBInstanceIdentifier: `${app}-${stage}-docdb-1`,
    DBClusterIdentifier: "shop",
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

## Cluster snapshot

This makes a backup of a cluster when you deploy it for the first time:

```ts [infra/database.ts]
import { DocDBClusterSnapshot } from "@notation/aws/resources/docdb";

export const beforeUpgrade = new DocDBClusterSnapshot("docdb:before-upgrade", {
  config: {
    DBClusterSnapshotIdentifier: `${app}-${stage}-before-upgrade`,
    DBClusterIdentifier: "shop",
  },
});
```

**If you remove the snapshot from your code, deploy deletes the backup.** Later deploys don't update it, so declare another snapshot for a newer backup. Only `Tags` can change.

Notation can't copy a snapshot or share it with another account.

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

| Resource | Permissions |
| :--- | :--- |
| Subnet group | `rds:CreateDBSubnetGroup`, `rds:DescribeDBSubnetGroups`, `rds:ModifyDBSubnetGroup`, `rds:DeleteDBSubnetGroup` |
| Instance | `rds:CreateDBInstance`, `rds:DescribeDBInstances`, `rds:ModifyDBInstance`, `rds:DeleteDBInstance` |
| Cluster snapshot | `rds:CreateDBClusterSnapshot`, `rds:DescribeDBClusterSnapshots`, `rds:DeleteDBClusterSnapshot` |
| Tags of these resources | `rds:ListTagsForResource`, `rds:AddTagsToResource`, `rds:RemoveTagsFromResource` |
| Elastic cluster snapshot | `docdb-elastic:CreateClusterSnapshot`, `docdb-elastic:GetClusterSnapshot`, `docdb-elastic:DeleteClusterSnapshot`, `docdb-elastic:ListTagsForResource`, `docdb-elastic:TagResource`, `docdb-elastic:UntagResource` |
