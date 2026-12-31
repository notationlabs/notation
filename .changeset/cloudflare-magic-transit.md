---
"@notation/cloudflare": minor
---

Add `magicTransit` to `@notation/cloudflare/resources`, for Cloudflare Magic Transit and Magic WAN. It has classes for sites, site ACLs, NetFlow configurations, Cloudflare One site ramps, redundancy groups, endpoint health checks, DNS and TCP protection rules, TCP protection filters and allowlist prefixes. The classes are untested, because Notation's test account doesn't have the product. Deploy changes them in place where Cloudflare allows it, and refuses to replace them. The API token needs the Magic Transit Write or Magic WAN Write permission, and DDoS Protection Write for the protection classes.
