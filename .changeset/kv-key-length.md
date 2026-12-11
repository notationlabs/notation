---
"@notation/cloudflare": patch
---

A KV namespace title is now limited to 512 Unicode code points, as Cloudflare counts it, so a title of emoji that fits is no longer refused. A KV key's length is now counted the way Cloudflare percent-encodes it, so keys containing characters such as `+`, `&` or `:` that fit are no longer refused.
