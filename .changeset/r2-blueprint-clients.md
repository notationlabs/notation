---
"@notation/cloudflare": patch
---

The R2 resources call Cloudflare through the `R2` client of `@notation/blueprints-cloudflare`, and act on each error as its blueprint describes it. `R2Bucket` now tries a create again while Cloudflare blocks a name that was deleted less than a minute ago. A create that Cloudflare answers with an error that the blueprint says changed nothing, such as the 500 error 10001 when a custom domain is attached, fails at once.

An error of an R2 call has Cloudflare's message. Deploy prints the method, the path that the request was sent to, the status and Cloudflare's code below it, such as `Cloudflare GET /accounts/123/r2/buckets/photos (status 403, code 10000)`. The path names the bucket or the domain that failed. A rate-limited R2 call is tried again after 5 seconds, and keeps Cloudflare's message.

The error that asks for `CLOUDFLARE_API_TOKEN` no longer says that the token needs only the Workers Scripts: Edit permission. It says that the token needs the permissions of the resources that the deploy changes.
