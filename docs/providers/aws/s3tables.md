# Amazon S3 Tables

Amazon S3 Tables stores Apache Iceberg tables in table buckets. A namespace groups the tables of a bucket.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                             | Manages                             | Status       |
| :-------------------------------- | :---------------------------------- | :----------- |
| [`S3TablesNamespace`](#namespace) | A group of tables in a table bucket | **Untested** |

S3 Tables is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3tables")
```

Import the class from the path of the service, `@notation/aws/resources/s3tables`.

Notation doesn't manage table buckets or tables. Create them outside Notation.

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

## Permissions

Deploy needs `CreateNamespace`, `GetNamespace` and `DeleteNamespace` of `s3tables`.
