---
"@notation/cloudflare": minor
---

`FirewallUserAgentRule`, `EmailRoutingRule`, `PagesDomain`, `MtlsCertificate` and `NotificationPolicy` are no longer **Untested**. Their docs say what the live tests cover.

Deploy can now replace some of them. It still refuses a replacement that would do harm:

- `PagesDomain`, because the website wouldn't be available at the domain for a while.
- `EmailRoutingRule`, because Cloudflare could reject mail.
- `MtlsCertificate`, because Cloudflare would delete the private key.
- `FirewallUserAgentRule` with another `ZoneId`, because requests that it blocks could reach the old zone.

`--override-loss-protection` allows the first three, but a new `ZoneId` or account stays refused.

These faults are fixed:

- Deploy refuses to change a `FirewallZoneLockdown` that is paused or has a `Priority`. Before, Cloudflare's update turned a paused rule on, which blocks visitors, and removed the priority. Declare a second rule with the new values instead.
- Deploy no longer changes a firewall access rule or a user agent rule again each time if its `Notes` or `Description` has a quote or an `&`.
- Deploy no longer changes an `EmailRoutingRule` again each time if its address has a capital letter.
- Deploy no longer changes a `NotificationPolicy` with a webhook again each time. It also waits for Cloudflare to show a new or changed policy.

The fixes of the firewall rules also apply to their Blood versions.
