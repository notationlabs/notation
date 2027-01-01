---
"@notation/cloudflare": minor
---

Add `gateway.GatewayList` to `@notation/cloudflare/resources`, which manages a list of hostnames, URLs, email addresses, IP addresses or other values for Cloudflare Gateway and Access policies. Deploy changes the name, description and items in place, and outputs the `ListId`. It refuses to replace a list, because that would delete the ID that policies use. The API token needs the Zero Trust Write permission.
