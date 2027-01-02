---
"@notation/cloudflare": minor
---

Deploy now refuses an update that would remove a setting that your code never had, if the setting can limit access. Before, the update removed a limit that someone added in the dashboard, often without showing it in the plan. The error names the setting. Add it to your code, or remove it in the dashboard. Until then, deploy can't change the resource. If plan shows the setting as drift, deploy also fails when your code hasn't changed.

- `AccessPolicy` and `AccessApplicationPolicy`: `Exclude` and `Require` rules, approvals, the session duration and the connection rules. Deploy still removes an `Exclude` or `Require` rule from a policy that denies.
- `AccessGroup`: `Exclude` and `Require` rules.
- `AccessApplication`: the allowed login methods, a shorter session duration, destinations, target criteria, linked policies that deny and the cookie settings. Deploy still removes a linked policy that gives access.
- `AccessIdentityProvider`: SCIM, the SAML certificate set and the settings in `Config`. Before, an update could turn off SCIM, so that users who were removed from your identity provider kept their access.
- `AccessMcpPortal` and `AccessMcpServer`: `SecureWebGateway`.
- `GatewayRule`: the expressions, the schedule, the expiration and the members of `RuleSettings`.
- `AccountToken`: the IP ranges, the expiry, the not-before time and policies that deny.

If you remove a limit from your code, deploy still removes it.
