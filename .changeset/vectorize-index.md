---
"@notation/cloudflare": minor
---

Add `vectorize.VectorizeIndex` to `@notation/cloudflare/resources`, which creates and deletes a Cloudflare Vectorize index. Cloudflare can't change an index, so deploy fails when its name, description or config changes, unless you pass `--replace` and `--override-loss-protection`.
