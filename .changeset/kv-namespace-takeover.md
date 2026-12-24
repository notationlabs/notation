---
"@notation/cloudflare": patch
---

Stop a first deploy from taking over an existing KV namespace that has the same title as a new `kv.KVNamespace`. A later `notation destroy` would have deleted that namespace and its keys. Deploy now fails, as the docs say.

If a deploy stops after Cloudflare creates a namespace and before notation records it, the next deploy also fails, and `notation destroy` doesn't delete the namespace. Delete it at Cloudflare and deploy again.
