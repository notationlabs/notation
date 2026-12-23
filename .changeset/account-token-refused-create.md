---
"@notation/cloudflare": patch
---

`AccountToken` fails with Cloudflare's error when Cloudflare refuses to create the token, for example for an IP range that is not valid. It used to say that the token may have been created.
