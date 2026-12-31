---
"@notation/aws": minor
"@notation/reconciler": patch
---

Add `s3.Bucket` and `s3.BucketPolicy` to `@notation/aws/resources`. `Bucket` manages an Amazon S3 bucket with its public access block, object ownership, default encryption, versioning and tags. Deploy leaves a setting alone if config never set it. Notation never deletes objects, and refuses a bucket name that is taken. `BucketPolicy` manages the policy of a bucket, and refuses to replace or delete a policy that it didn't write. The deploying identity needs the `s3` permissions in the AWS S3 docs.
