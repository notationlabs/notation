---
"@notation/cloudflare": patch
---

The R2 resources call the clients that the blueprints repo generates from the R2 blueprints, and act on each error as its blueprint describes it. `R2Bucket` now tries a create again while Cloudflare blocks a name that was deleted less than a minute ago. An error that Cloudflare answers with now shows Cloudflare's message as `CloudflareError: <message>`.
