# Amazon Timestream

Timestream for LiveAnalytics stores measurements over time in tables, and each table belongs to a database. **AWS accepts no new customers for it since June 20, 2025**, so these resources only work in an account that already uses it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`TimestreamWriteDatabase`](#database) | A group of tables with one encryption key | **Untested** |
| [`TimestreamWriteTable`](#table) | A table of measurements | **Untested** |

Amazon Timestream is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-timestream-write")
```

Import the classes from the path of the service, `@notation/aws/resources/timestream-write`.

## Database

```ts [infra/metrics.ts]
import {
  TimestreamWriteDatabase,
  TimestreamWriteTable,
} from "@notation/aws/resources/timestream-write";

export const metrics = new TimestreamWriteDatabase("metrics:db", {
  config: {
    DatabaseName: "metrics",
    KmsKeyId:
      "arn:aws:kms:eu-west-1:123456789012:key/a1b2c3d4-5678-90ab-cdef-example11111",
  },
});
```

`KmsKeyId` is required, and it encrypts all tables of the database. Write it in the form that AWS returns, because deploy compares the two values. `DatabaseName` can't change. AWS refuses to delete a database that still has tables.

## Table

```ts [infra/metrics.ts]
export const requests = new TimestreamWriteTable("metrics:requests", {
  config: {
    DatabaseName: metrics.outputRef("DatabaseName"),
    TableName: "requests",
    RetentionProperties: {
      MemoryStoreRetentionPeriodInHours: 24,
      MagneticStoreRetentionPeriodInDays: 365,
    },
  },
});
```

**A delete of the table deletes its data, and you can't undo it.** A shorter retention also deletes data. Timestream permanently deletes the records that are older than `MagneticStoreRetentionPeriodInDays`.

`DatabaseName` and `TableName` can't change. Deploy can change `RetentionProperties` and `MagneticStoreWriteProperties`, but it refuses to remove them. Notation doesn't manage custom partition keys, so the table gets the default partitioning.

## Permissions

Deploy needs these permissions of `timestream`:

- `DescribeEndpoints`, `TagResource`, `UntagResource` and `ListTagsForResource` for both
- `CreateDatabase`, `DescribeDatabase`, `UpdateDatabase` and `DeleteDatabase` for a database
- `CreateTable`, `DescribeTable`, `UpdateTable` and `DeleteTable` for a table
