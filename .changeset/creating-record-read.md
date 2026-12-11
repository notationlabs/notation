---
"@notation/reconciler": patch
---

A deploy that stopped after the provider made a resource, but before it recorded the resource, no longer leaves the resource orphaned. The next deploy reads the resource before it creates it again, and takes it over if it exists. Before, the next deploy created the resource again and relied on the provider to report that it exists, so a resource that refuses to take over an existing resource, such as a Cloudflare `WorkerScript` or `R2Bucket`, failed every later deploy. The read runs only for a resource with a "creating" record whose class has `read` and whose key is made only of params.
