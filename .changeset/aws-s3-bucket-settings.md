---
"@notation/aws": minor
---

Add three settings of S3 buckets to `s3` in `@notation/aws/resources`:

- `s3.BucketCors` manages the CORS rules.
- `s3.BucketLifecycleConfiguration` manages the rules that expire objects or move them to another storage class. S3 also applies them to the objects that are already in the bucket.
- `s3.BucketWebsite` manages static website hosting.

Deploy refuses a bucket that already has the setting. None of them has a Blood version.
