---
"@notation/cloudflare": minor
---

Deploy now refuses an update that would remove a limit that your code never had, such as one that someone added in the dashboard. Before, the update removed the limit, and the plan didn't show it. The error names the limit. Add it to your code, or remove it in the dashboard. If you don't change the code of the resource, deploy keeps the limit.

- `AccessPolicy` and `AccessApplicationPolicy`: `Exclude` and `Require` rules, approvals, the session duration and the connection rules.
- `AccessGroup`: `Exclude` and `Require` rules.
- `AccessApplication`: the allowed login methods, a shorter session duration, destinations, target criteria, linked policies and the cookie settings.
- `AccessIdentityProvider`: SCIM, the SAML certificate set and the settings in `Config`. Before, an update could turn off SCIM, so that users who were removed from your identity provider kept their access.
- `AccessMcpPortal` and `AccessMcpServer`: `SecureWebGateway`.
- `GatewayRule`: the expressions, the schedule, the expiration and the members of `RuleSettings`.
- `AccountToken`: the IP ranges, the expiry, the not-before time and policies that deny.

If you remove a limit from your code, deploy still removes it.
