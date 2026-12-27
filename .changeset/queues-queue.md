---
"@notation/cloudflare": minor
---

Add `queues.Queue` to `@notation/cloudflare/resources`, which creates a Cloudflare queue and manages its name, delivery delay, pause and message retention. Deploy fails when the account already has a queue with the name, and refuses a change of jurisdiction, because it would delete the queue's messages. An `r2.R2EventNotification` can take its `QueueId` from the queue. The API token needs the Queues Edit permission.
