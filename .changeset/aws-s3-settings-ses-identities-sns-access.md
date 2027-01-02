---
"@notation/aws": minor
---

Add 10 resources of S3, SNS, EventBridge and SES.

From `@notation/aws/resources`:

- `s3.BucketNotificationConfiguration`, `s3.BucketLogging`, `s3.BucketObjectLockConfiguration`, `s3.BucketAccelerateConfiguration` and `s3.BucketRequestPayment`
- `sns.TopicPermission` and `sns.PlatformApplication`
- `eventBridge.EventBridgeApiDestination`

From `@notation/aws/resources/sesv2`, after you install `@notation/blueprints-aws-sesv2`:

- `SESv2EmailIdentity` and `SESv2EmailIdentityPolicy`

They are **Untested**. They only follow their blueprints, and deploy refuses to replace them. They have no Blood version. The credentials of a platform application and the private DKIM key of an email identity must be credentials, because the state would store plain text.
