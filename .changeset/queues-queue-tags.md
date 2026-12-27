---
"@notation/cloudflare": minor
---

Add `queues.QueueTags` to `@notation/cloudflare/resources`, which sets the tags of a Cloudflare queue. Deploy fails when the queue already has tags that notation didn't set. The API token needs the Tag Write permission.
