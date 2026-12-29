---
"@notation/cloudflare": minor
---

Add `pipelines.PipelinesStream` to `@notation/cloudflare/resources`, which manages a stream of Cloudflare Pipelines. A stream receives events over HTTP or from a Worker. Deploy changes its HTTP and Worker binding settings in place, and refuses to replace a stream, because that would delete its buffered events. The API token needs the Pipelines Write and Workers R2 Storage Write permissions.
