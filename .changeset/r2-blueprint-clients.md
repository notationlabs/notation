---
"@notation/cloudflare": patch
---

The R2 resources call the clients that the blueprints repo generates from the R2 blueprints, and act on each error as its blueprint describes it. `R2Bucket` now tries a create again while Cloudflare blocks a name that was deleted less than a minute ago. An error that Cloudflare answers with now shows the method, the path that the request was sent to, the status, Cloudflare's code and Cloudflare's message, such as `Cloudflare API GET /accounts/123/r2/buckets/photos failed with status 403 and code 10000: Authentication error`. The path names the bucket or the domain that failed. An error that deploy tries again, such as the error for a bucket name that was deleted less than a minute ago, has the same message. A create that Cloudflare answers with an error that the blueprint says changed nothing, such as the 500 error 10001 when a custom domain is attached, fails at once.

The error that asks for `CLOUDFLARE_API_TOKEN` no longer says that the token needs only the Workers Scripts: Edit permission. It says that the token needs the permissions of the resources that the deploy changes.
