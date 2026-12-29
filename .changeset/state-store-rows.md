---
"@notation/cloudflare": minor
---

The Cloudflare state store uses `@notation/durable` 0.13, which writes fewer rows. After `notation state deploy`, the next command that connects to a deployment in the store moves its saved state to a new table layout. An interrupted deploy can still be finished.

Connect to every deployment with this version before you use a later minor version of `@notation/durable`, which can no longer read the earlier layout.
