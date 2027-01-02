---
"@notation/cloudflare": minor
---

Manage Cloudflare zones and rulesets:

- `zones.ZoneSetting` sets one setting of a zone, such as `min_tls_version`. The zone keeps the value when you remove the resource.
- `rulesets.ZoneRuleset` has the rules of a zone in one phase, such as firewall, redirect or cache rules. Deploy refuses to take over, change or delete rules that it didn't make.
- `zones.Zone` adds a domain to your account. Deploy refuses a domain that is in the account already, and deletes one only with `AllowDelete: true`.
- `zones.ZoneHold` turns the hold of an Enterprise zone on or off.
- `rulesets.AccountRuleset` has the rules of an account.

`Zone`, `ZoneHold` and `AccountRuleset` are **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them. None of the five has a Blood version.
