---
"@notation/cloudflare": minor
---

An update of these Cloudflare resources no longer removes what someone else has set and your code leaves out. Before, the plan didn't show the removal.

- `AccountToken` keeps its IP ranges, its expiry and its not-before time.
- `AccessIdentityProvider` keeps its SCIM settings and its SAML certificate set. Before, an update could turn off SCIM, so that users who were removed from your identity provider kept their access. Deploy now refuses an update if the provider has a setting that it doesn't know.
- `GatewayRule` keeps its expressions, description, settings, schedule and expiration.
- `GatewayList` keeps its description.
- `Queue` keeps its message retention period.
- `Workflow` keeps its limits, concurrency and retention, except for a step limit that is the default of a plan.
- `TunnelConfiguration` keeps its `OriginRequest`, and the settings there that it doesn't have, such as `bastionMode`.
- `R2CustomDomain` keeps its ciphers.
- `R2LifecycleRule` keeps its prefix and its transitions. Before, a rule could lose its prefix and delete more objects.

Deploy still removes a setting that you delete from your code.
