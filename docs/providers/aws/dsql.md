# Amazon Aurora DSQL

Aurora DSQL is a serverless SQL database that works with PostgreSQL clients. A cluster holds the database, and a stream sends its changes to Amazon Kinesis.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                     | Manages                                             | Status       |
| :------------------------ | :-------------------------------------------------- | :----------- |
| [`DSQLCluster`](#cluster) | A database in one region                            | **Untested** |
| [`DSQLStream`](#stream)   | A copy of each committed change in a Kinesis stream | **Untested** |

Aurora DSQL is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-dsql")
```

Import the classes from the path of the service, `@notation/aws/resources/dsql`. AWS assigns the IDs of clusters and streams. `Tags` is an object, and deploy removes a tag that isn't in your code.

## Cluster

```ts [infra/orders.ts]
import { DSQLCluster } from "@notation/aws/resources/dsql";

export const orders = new DSQLCluster("orders", {
  config: {
    DeletionProtectionEnabled: true,
    RecoveryPeriodInDays: 7,
    Tags: { team: "shop" },
  },
});
```

The outputs are `Identifier`, `Arn` and `Endpoint`, which clients connect to.

**A delete removes the database.** AWS refuses it while `DeletionProtectionEnabled` is `true`. To destroy the cluster, set it to `false` and deploy first. With a recovery period, AWS keeps a deleted cluster for that time, and you can restore its data to a new cluster.

| Parameter                   | Description                                                                                        |
| :-------------------------- | :------------------------------------------------------------------------------------------------- |
| `DeletionProtectionEnabled` | Required                                                                                           |
| `RecoveryPeriodInDays`      | 0 to 35 days. A lower value deletes the older restore points at once. Use `0` to turn recovery off |
| `KmsEncryptionKey`          | The KMS key. Use `"AWS_OWNED_KMS_KEY"` to go back to the key of AWS                                |
| `MetricGroups`              | `[{ metricGroup: "STATEMENT_STATISTICS" }]` turns on more metrics                                  |
| `Policy`                    | Fixed. The resource policy as a JSON string                                                        |
| `Source`                    | Fixed. Restores another cluster to a point in time                                                 |
| `Ephemeral`, `EarlyAccess`  | Fixed. **AWS deletes an ephemeral cluster when its time is over**, even with deletion protection   |

Deploy refuses to remove `RecoveryPeriodInDays` or `KmsEncryptionKey` from your code, and doesn't notice if someone changes them in AWS.

The resource doesn't manage multi-region clusters or versions of the database engine.

## Stream

A stream needs a Kinesis data stream in the same account and region, and a role that can write to it:

```ts [infra/orders.ts]
import { DSQLStream } from "@notation/aws/resources/dsql";

export const changes = new DSQLStream("orders:changes", {
  config: {
    ClusterIdentifier: orders.outputRef("Identifier"),
    TargetDefinition: {
      kinesis: {
        streamArn: "arn:aws:kinesis:eu-west-1:123456789012:stream/orders",
        roleArn: "arn:aws:iam::123456789012:role/orders-changes",
      },
    },
    Ordering: "UNORDERED",
    Format: "JSON",
  },
});
```

Only `Tags` can change. The role must trust `dsql.amazonaws.com`. Connect to an idle cluster before you deploy, because the cluster must be active when AWS creates the stream. When you delete the stream, the Kinesis stream and the records in it stay.

## Permissions

| Resource     | Permissions                                                                                 |
| :----------- | :------------------------------------------------------------------------------------------ |
| Cluster      | `dsql:CreateCluster`, `dsql:GetCluster`, `dsql:UpdateCluster`, `dsql:DeleteCluster`         |
| Stream       | `dsql:CreateStream`, `dsql:GetStream`, `dsql:DeleteStream`, and `iam:PassRole` for the role |
| Tags of both | `dsql:TagResource`, `dsql:UntagResource`                                                    |

`RecoveryPeriodInDays` also needs `dsql:UpdateClusterRecoveryConfiguration`, `Policy` needs `dsql:PutClusterPolicy`, and `Source` needs `dsql:CreateClusterFromSource`. If the cluster uses a KMS key of yours, a stream needs `kms:Decrypt` on it.
