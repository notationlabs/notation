---
"@notation/cloudflare": patch
---

Bring `WorkersRoute` up to date with its blueprint. A `Pattern` whose host name ends in a dot, such as `example.com./*`, now fails before deploy calls Cloudflare, which refuses it.
