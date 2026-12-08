---
"@notation/cloudflare": minor
---

`R2Bucket` follows the R2 bucket blueprint at 2.4.1. `BucketName` accepts at most 63 characters, since Cloudflare refuses a name of 64. `LocationHint` accepts each region in uppercase too, such as `"WNAM"`, and `"auto"`, which lets Cloudflare choose. `Jurisdiction` no longer accepts `"fedramp-high"`, which Cloudflare refuses as an unknown value.
