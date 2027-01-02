---
"@notation/aws": minor
---

Mark seven settings of S3 buckets as tested, because their live tests now pass: `BucketNotificationConfiguration`, `BucketLogging`, `BucketReplicationConfiguration`, `BucketIntelligentTieringConfiguration`, `BucketInventoryConfiguration`, `BucketAnalyticsConfiguration` and `BucketRequestPayment`. The S3 page says what the tests cover. They have no Blood version.

- Deploy can now replace a `BucketIntelligentTieringConfiguration` or a `BucketInventoryConfiguration`, for example if you change its `Id`.
- Deploy still refuses to replace the other five, because events, log lines, copies or the analysis would be lost, or someone else would pay for the requests.
- `BucketObjectLockConfiguration` and `BucketAccelerateConfiguration` stay **Untested**. A live test turns Object Lock on for a bucket, but sets no default retention.
