---
"@notation/cloudflare": minor
---

Add `lists.RulesList` to `@notation/cloudflare/resources`, which manages a Cloudflare list of IP addresses, redirects, hostnames or ASNs. Notation doesn't manage the items of the list. Deploy changes the description in place and never takes over an existing list. It refuses to replace a list, because that would delete its items. A Blood app declares the same resource with `notation.cloudflare.rules_list`. The API token needs the Account Filter Lists Edit permission.
