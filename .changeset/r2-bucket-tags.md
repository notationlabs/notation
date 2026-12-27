---
"@notation/cloudflare": minor
---

Add `r2.R2BucketTags` to `@notation/cloudflare/resources`, which sets the tags of an R2 bucket. Deploy fails when the bucket already has tags that notation didn't set, and `notation plan` refuses a bucket outside the `default` jurisdiction, because Cloudflare doesn't allow tags there. The API token needs the Tag Write permission.
