---
"@notation/cloudflare": patch
---

Fix deploys that failed when Cloudflare's reads were behind a change of a `QueueConsumer`. The deploy now reads a new consumer again when the first read doesn't find it. A replace no longer fails with `already has a consumer` when Cloudflare still lists the consumer that it just deleted. A deploy also waits when Cloudflare doesn't find the queue of a new consumer yet.
