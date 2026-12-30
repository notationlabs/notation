---
"@notation/cloudflare": minor
---

Add `queues.QueuesEventSubscription` to `@notation/cloudflare/resources`, which sends events of a Cloudflare service, such as the completed instances of a workflow, to a queue. Deploy changes the name, the queue and the events in place, and sets back a subscription that was changed outside notation. Create fails when the workflow or the Worker already has a subscription.
