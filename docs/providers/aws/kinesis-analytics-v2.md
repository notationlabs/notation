# Amazon Managed Service for Apache Flink

Amazon Managed Service for Apache Flink runs Flink applications. A snapshot stores the state of an application, so that you can start it again from that point. Create the application with another tool.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                            | Manages                                                   | Status       |
| :--------------------------------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`KinesisAnalyticsV2Snapshot`](#enhanced-snapshot)               | A snapshot that exists on its own                         | **Untested** |
| [`KinesisAnalyticsV2ApplicationSnapshot`](#application-snapshot) | A snapshot that AWS deletes together with its application | **Untested** |

Managed Service for Apache Flink is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kinesis-analytics-v2")
```

Import the classes from the path of the service, `@notation/aws/resources/kinesis-analytics-v2`.

**Destroying either resource deletes the snapshot.** You can't start the application from it again. Deploy fails if a snapshot with this name already exists.

Deploy takes the snapshot once and waits until it is ready. Later deploys don't take it again. If you delete the snapshot outside Notation, the next deploy takes a new one with the state of that moment.

If a snapshot fails, its name stays in use. Destroy the resource before you try again.

## Enhanced snapshot

```ts [infra/orders.ts]
import { KinesisAnalyticsV2Snapshot } from "@notation/aws/resources/kinesis-analytics-v2";

export const beforeUpgrade = new KinesisAnalyticsV2Snapshot("before-upgrade", {
  config: {
    SnapshotName: "orders-before-upgrade",
    ApplicationName: "orders",
    SnapshotDescription: "State before the upgrade to Flink 2",
  },
});
```

The application must be running on Flink 1.20 or later, in enhanced snapshot mode. Names that start with `SYSTEMSNAPSHOT` are reserved.

`SnapshotName` and `ApplicationName` are required. Only `Tags`, an object with a value for each key, can change. Deploy refuses other changes, and can't see one that was made outside your code. Notation can't import a snapshot from S3.

## Application snapshot

Use this class for an application in the legacy snapshot mode:

```ts [infra/orders.ts]
import { KinesisAnalyticsV2ApplicationSnapshot } from "@notation/aws/resources/kinesis-analytics-v2";

export const legacy = new KinesisAnalyticsV2ApplicationSnapshot("legacy", {
  config: {
    ApplicationName: "payments",
    SnapshotName: "payments-before-upgrade",
  },
});
```

Both parameters are required, and neither can change. AWS refuses this call for an application with enhanced snapshots.

## Permissions

Deploy needs these permissions of `kinesisanalytics`:

| Class                                   | Permissions                                                                                                   |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| `KinesisAnalyticsV2Snapshot`            | `CreateSnapshot`, `DescribeSnapshot`, `DeleteSnapshot`, `ListTagsForResource`, `TagResource`, `UntagResource` |
| `KinesisAnalyticsV2ApplicationSnapshot` | `CreateApplicationSnapshot`, `DescribeApplicationSnapshot`, `DeleteApplicationSnapshot`                       |

If your own KMS key encrypts the application, an enhanced snapshot also needs `kms:Decrypt` and `kms:GenerateDataKey` on the key.
