---
"@notation/reconciler": patch
---

Fix deploys that run in a Cloudflare Worker, such as Factory's deployer. Since 0.41.0, each request that creates, changes or deletes a resource failed there with `Invalid redirect value`.
