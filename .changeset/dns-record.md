---
"@notation/cloudflare": minor
---

Add `dns.DNSRecord` to `@notation/cloudflare/resources`, which creates, updates and deletes a DNS record of a Cloudflare zone. Deploy fails when the zone already has an identical record, and never takes that record over.
