---
"@notation/cloudflare": minor
---

Add `r2.R2EventNotification` to `@notation/cloudflare/resources`, which sends messages to a Cloudflare queue when the objects of an R2 bucket change. It takes the ID of the queue, as notation has no resource for queues yet. Deploy fails when the bucket already has rules for the queue that notation didn't set, and `notation plan` refuses rules that overlap.
