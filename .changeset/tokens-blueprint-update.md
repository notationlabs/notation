---
"@notation/cloudflare": patch
---

Bring `AccountToken` up to date with its blueprint. An update with a policy that maps a resource to an empty map now fails before deploy sends it to Cloudflare. Before, Cloudflare refused the update but still applied its other changes, such as a new name or new IP ranges.
