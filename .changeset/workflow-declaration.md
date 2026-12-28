---
"@notation/cloudflare": minor
---

Add `$workflow` to `@notation/cloudflare/workers`, which declares a Cloudflare workflow next to its class. The Worker that binds it and exports the class runs it, and any other Worker can bind it. In `env`, its type is `Workflow` with the params of the class. `WorkerScript` accepts the binding type `workflow`.
