---
"@notation/cloudflare": patch
---

Bring the R2 resources up to date with their blueprints:

- `R2PublicAccess` no longer fails a deploy when Cloudflare still shows the r2.dev domain as off after turning it on. The deploy that turns it on now waits 30 seconds, so that the next one doesn't read it as off.
- `R2LifecycleRule` no longer fails a deploy when Cloudflare answers the read after the create that the new bucket doesn't exist.
- `R2LifecycleRule` refuses a negative `MaxAge` in `DeleteObjectsTransition`. Cloudflare accepts it, but then uploads to the bucket and listings of its objects fail.
- `R2BucketLockConfiguration` refuses a rule `Id` with an unpaired surrogate, which Cloudflare fails to store in some locations.
- `R2EventNotification` tries again when Cloudflare refuses rules because another write for the queue ran at the same time.
- `R2CustomDomain` says to delete the DNS record when the zone already has one for the domain. Before, the deploy failed with "R2 custom domain was not found".
- `R2CustomDomain` says that `Enabled` may have changed when Cloudflare refuses an update because of a cipher name.
- `R2Bucket` says what to delete when Cloudflare refuses to delete a bucket that has incomplete multipart uploads or event notification rules.
