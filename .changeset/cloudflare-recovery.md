---
"@notation/cloudflare": patch
---

After Cloudflare rate limits a KV create or an R2 change that depends on a previous read, Notation checks the key or reads the current settings again before retrying.

After a lost create reply, Notation checks the consumer type and Worker before accepting a queue consumer, and both name and Durable Object namespace before accepting a container application. If a consumer blocks a retry, remove it only after confirming the interrupted deploy created it.
