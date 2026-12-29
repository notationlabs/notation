---
"@notation/cloudflare": minor
"@notation/core": minor
"@notation/cli": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/aws": minor
---

A deploy that has lost the lock of its deployment makes no more changes. The Cloudflare state store checks the lock on each write, and Notation checks it before each request that changes a provider. `@notation/resource` exports `beforeChange()` for a resource that sends such a request without the global `fetch`.

This version refuses a state store that doesn't check the lock. Update `@notation/cloudflare`, let the active deploys of every stage finish, and run `notation state deploy`.

`@notation/cloudflare/coordinator` exports the coordinator for a Worker of your own.
