---
"@notation/cloudflare": minor
---

Add `queues.QueueConsumer` to `@notation/cloudflare/resources`, which connects a Cloudflare queue to a Worker with a `queue` handler, or lets HTTP clients pull its messages. It manages the dead-letter queue, batches, retries and concurrency. Deploy fails when the queue already has a consumer that notation didn't create, and `notation plan` refuses a setting that the type of consumer doesn't have. A deploy of a `queues.Queue` no longer fails when Cloudflare doesn't find the new queue straight away.
