---
"@notation/cloudflare": minor
---

Add `access.AccessPolicy` to `@notation/cloudflare/resources`, which manages a reusable policy of Cloudflare Access. Plan fails for a rule that the policy's decision can't have, and for an IPv4 address written as IPv6, which Cloudflare would store as a much larger range.
