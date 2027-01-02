# Amazon S3 Vectors

Amazon S3 Vectors stores vectors in vector buckets, and searches them by similarity. A policy on a vector bucket says who can use the bucket and its indexes.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                  | Manages                     | Status       |
| :----------------------------------------------------- | :-------------------------- | :----------- |
| [`S3VectorsVectorBucketPolicy`](#vector-bucket-policy) | Who can use a vector bucket | **Untested** |

S3 Vectors is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3vectors")
```

Import the class from the path of the service, `@notation/aws/resources/s3vectors`.

Notation has no resource for vector buckets or indexes. Create them outside Notation and pass the ARN of the bucket.

## Vector bucket policy

```ts [infra/search.ts]
import { S3VectorsVectorBucketPolicy } from "@notation/aws/resources/s3vectors";

const VectorBucketArn =
  "arn:aws:s3vectors:eu-west-1:111122223333:bucket/shop-search";

export const readers = new S3VectorsVectorBucketPolicy("search-readers", {
  config: {
    VectorBucketArn,
    Policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::444455556666:root" },
          Action: ["s3vectors:QueryVectors", "s3vectors:GetVectors"],
          Resource: `${VectorBucketArn}/index/products`,
        },
      ],
    }),
  },
});
```

`VectorBucketArn` is fixed. Deploy replaces the whole `Policy` in place.

- **Write an account as its root ARN**, as above. AWS changes a bare account ID to this ARN, and deploy would then see a difference each time.
- **A policy that AWS accepts might not work.** AWS accepts an `s3vectors` action that doesn't exist, and the ARN of another bucket.
- **A bucket has one policy.** Deploy refuses a bucket that already has one. If someone else sets a policy just before deploy does, deploy overwrites it.

**Destroying the policy takes away the access that it gives**, and lifts what it denies. AWS deletes the policy with its bucket.

## Permissions

Deploy needs `s3vectors:PutVectorBucketPolicy`, `s3vectors:GetVectorBucketPolicy` and `s3vectors:DeleteVectorBucketPolicy`.
