---
"@notation/cloudflare": minor
---

Add `r2.R2CorsPolicy` to `@notation/cloudflare/resources`, which sets the CORS policy of an R2 bucket. Deploy fails when the bucket already has a policy that notation didn't create, and refuses origins that Cloudflare accepts but never matches, such as `https://example.com/`.
