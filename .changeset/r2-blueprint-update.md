---
"@notation/cloudflare": patch
---

Bring the R2 resources up to date with their blueprints:

- `R2PublicAccess` no longer fails a deploy when Cloudflare still shows the r2.dev domain as off straight after turning it on.
- `R2LifecycleRule` refuses a negative `MaxAge` in `DeleteObjectsTransition`. Cloudflare accepts it, but then uploads to the bucket and listings of its objects fail.
- `R2BucketLockConfiguration` refuses a rule `Id` with an unpaired surrogate, which Cloudflare fails to store in some locations.
- `R2EventNotification` tries again when Cloudflare refuses rules because another write for the queue ran at the same time.
- `R2Bucket` says what to delete when Cloudflare refuses to delete a bucket that has incomplete multipart uploads or event notification rules.
