# API Shield

Cloudflare API Shield protects the APIs of a zone. A token validation rule checks the JSON Web Token (JWT) of each request, and logs or blocks a request that fails the check.

> **This resource is Untested.** Notation's test account doesn't have API Shield, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ApiShieldTokenRule`](#token-validation-rule) | A rule that checks the JWTs of requests | **Untested** |

Cloudflare recommends custom rules of its Web Application Firewall (WAF) for new policies. It still supports token validation rules.

Deploying a rule requires a `CLOUDFLARE_API_TOKEN` with the **Domain API Gateway** permission on the zone, or **Account API Gateway** on the account (see [Cloudflare Overview](./overview.md)).

## Token validation rule

First add a token configuration in the Cloudflare dashboard, because Notation doesn't manage one. It says where a request has its token and which keys sign it. Then declare the rule with `apiShield.ApiShieldTokenRule` from `@notation/cloudflare/resources`:

```ts [infra/api-rules.ts]
import { apiShield } from "@notation/cloudflare/resources";

export const requireToken = new apiShield.ApiShieldTokenRule("rule:jwt", {
  config: {
    ZoneId: "<zone ID>",
    Title: "Require a valid token",
    Description: "Requests to the API need a token from our login",
    Action: "log", // ← reports a request without blocking it
    Enabled: true,
    Expression: 'is_jwt_valid("<token configuration ID>")',
    Selector: { include: [{ host: ["api.example.com"] }] },
  },
});
```

The rule applies to the endpoints that are saved in Endpoint Management and that `Selector` matches. **It also applies to matching endpoints that you save later.** Start with `Action: "log"`, and change it to `"block"` once the logs show only requests that you want to stop.

`Selector.exclude` leaves out endpoints by their IDs, such as `exclude: [{ operation_ids: ["<operation ID>"] }]`.

Deploy changes everything except `ZoneId` in place. Notation doesn't manage the order of the rules. Set the order in the dashboard.

If a deploy stops while it creates a rule, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`apiShield.ApiShieldTokenRule` outputs `TokenRuleId`. Every parameter is required, because Cloudflare doesn't document how to remove one:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `Title` | Name of at most 50 characters |
| `Description` | Description of at most 500 characters |
| `Action` | `"log"` or `"block"` |
| `Enabled` | Whether the rule applies |
| `Expression` | Condition that a request must meet. It can name token configurations of the same zone |
| `Selector` | The endpoints that the rule applies to, as `{ include?: { host? }[], exclude?: { operation_ids? }[] }` |
