---
"@notation/cloudflare": minor
---

Add `r2.R2LocalUploads` to `@notation/cloudflare/resources`, which turns on local uploads for an R2 bucket. Deploy fails when they are already on and notation didn't turn them on, and `notation plan` refuses a bucket outside the `default` jurisdiction, because Cloudflare doesn't allow local uploads there.
