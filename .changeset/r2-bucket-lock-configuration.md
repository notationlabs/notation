---
"@notation/cloudflare": minor
---

Add `r2.R2BucketLockConfiguration` to `@notation/cloudflare/resources`, which sets the lock rules of an R2 bucket. Deploy fails when the bucket already has lock rules that notation didn't create, and refuses two rules with the same `Id`, because Cloudflare can silently store only one of them.
