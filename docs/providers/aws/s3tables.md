# Amazon S3 Tables

Amazon S3 Tables stores Apache Iceberg tables in table buckets. A namespace groups the tables of a bucket, and S3 Storage Lens measures how the buckets are used.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                             | Manages                             | Status       |
| :---------------------------------------------------------------- | :---------------------------------- | :----------- |
| [`S3TablesTableBucket`](#table-bucket)                            | A bucket that holds tables          | **Untested** |
| [`S3TablesStorageLensConfiguration`](#storage-lens-configuration) | Metrics about table buckets         | **Untested** |
| [`S3TablesNamespace`](#namespace)                                 | A group of tables in a table bucket | **Untested** |

S3 Tables is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3tables")
```

Import the classes from the path of the service, `@notation/aws/resources/s3tables`.

Notation doesn't manage tables. Create them outside Notation.

## Table bucket

```ts [infra/analytics.ts]
import { S3TablesTableBucket } from "@notation/aws/resources/s3tables";

export const bucket = new S3TablesTableBucket("tables:shop", {
  config: {
    TableBucketName: "shop",
    StorageClassConfiguration: { storageClass: "INTELLIGENT_TIERING" },
  },
});
```

Deploy fails if the name already exists in the account and region. The output `Arn` is what a namespace takes as its `TableBucketARN`.

**Deploy can change only `Tags`.** It sets `EncryptionConfiguration` and `StorageClassConfiguration` when it creates the bucket, and refuses a later change. Change them in AWS and leave your code as it is. Deploy doesn't see the change.

S3 refuses to delete a bucket that has tables or namespaces. Deploy never empties it.

If a deploy stops during the create, look for the bucket in AWS before you deploy again, and delete it if it is yours.

## Namespace

```ts [infra/analytics.ts]
import { S3TablesNamespace } from "@notation/aws/resources/s3tables";

export const sales = new S3TablesNamespace("tables:sales", {
  config: {
    TableBucketARN: "arn:aws:s3tables:eu-west-1:123456789012:bucket/shop",
    Namespace: "sales",
  },
});
```

`Namespace` has up to 255 lowercase letters, digits and `_`, and can't start with `aws`. Deploy refuses a change of either parameter, and fails if the namespace already exists.

**S3 refuses to delete a namespace that has tables.** Move or delete them first. Deploy never deletes tables.

## Storage Lens configuration

```ts [infra/analytics.ts]
import { S3TablesStorageLensConfiguration } from "@notation/aws/resources/s3tables";

export const usage = new S3TablesStorageLensConfiguration("tables:usage", {
  config: {
    StorageLensId: "shop-usage",
    StorageLensConfigurationId: "shop-usage", // <- must equal StorageLensId
    AdvancedMetricsCategories: ["StorageMetrics"],
    IsEnabled: true,
    Include: { tableBuckets: [bucket.outputRef("Arn")] },
  },
});
```

These parameters are required, except `Include`. `Exclude` leaves buckets or regions out, `DataExport` sends the metrics to CloudWatch, a bucket or tables, and `AwsOrg` measures a whole organization. Deploy refuses to remove one of these four or `Tags` once it is set. Neither ID can change.

- **Region** – AWS keeps the configuration in the region where deploy creates it. Always deploy to that region.
- **Tags** – Deploy can't see whether the live tags differ from your code.
- **Existing configurations** – Deploy refuses one that exists. If someone else creates it between deploy's check and its create, deploy overwrites it.

## Permissions

Deploy needs these permissions of `s3tables`:

| Resource                   | Permissions                                                                                                                                                                 |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Table bucket               | `CreateTableBucket`, `GetTableBucket`, `DeleteTableBucket`, `PutTableBucketEncryption`, `PutTableBucketStorageClass`, `ListTagsForResource`, `TagResource`, `UntagResource` |
| Namespace                  | `CreateNamespace`, `GetNamespace`, `DeleteNamespace`                                                                                                                        |
| Storage Lens configuration | `PutStorageLensConfiguration`, `GetStorageLensConfiguration`, `DeleteStorageLensConfiguration`, `TagResource`, `UntagResource`                                              |

An export to tables also needs `CreateTableBucket` and `PutTableBucketPolicy`. A configuration with `AwsOrg` needs `DescribeOrganization` and `ListAWSServiceAccessForOrganization` of `organizations`.
