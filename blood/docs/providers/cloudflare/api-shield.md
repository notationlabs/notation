# API Shield

Cloudflare API Shield protects the APIs of a zone. A token validation rule checks the JSON Web Token (JWT) of each request, and logs or blocks a request that fails the check.

> **This resource is Untested.** Notation's test account doesn't have API Shield, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still change it in place or destroy it.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`api_shield_token_rule`](#token-validation-rule) | A rule that checks the JWTs of requests | **Untested** |

Cloudflare recommends custom rules of its Web Application Firewall (WAF) for new policies. It still supports token validation rules.

Deploying a rule requires a `CLOUDFLARE_API_TOKEN` with the **Domain API Gateway** permission on the zone, or **Account API Gateway** on the account (see [Cloudflare Overview](./overview.md)).

## Token validation rule

First add a token configuration in the Cloudflare dashboard, because Notation doesn't manage one. It says where a request has its token and which keys sign it. Then declare the rule. Call `notation.cloudflare.api_shield_token_rule` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/api_rules.blood]
pub fn declare_api_rules() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.api_shield_token_rule(
        id: "require-token",
        zone_id: .Id("<zone ID>"),
        title: "Require a valid token",
        description: "Requests to the API need a token from our login",
        action: .Log, // ← reports a request without blocking it
        enabled: true,
        expression: "is_jwt_valid(\"<token configuration ID>\")",
        selector: .{ include: .Some([.{ host: .Some(["api.example.com"]) }]) },
    )
}
```

The rule applies to the endpoints that are saved in Endpoint Management and that `selector` matches. **It also applies to matching endpoints that you save later.** Start with `.Log`, and change it to `.Block` once the logs show only requests that you want to stop.

Deploy changes everything except `zone_id` in place. Notation doesn't manage the order of the rules. Set the order in the dashboard.

If a deploy stops while it creates a rule, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`api_shield_token_rule(options: ApiShieldTokenRuleOptions) -> ApiShieldTokenRule` declares `cloudflare/api-shield/ApiShieldTokenRule`. `token_rule_id()` returns its ID. Every option is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `zone_id` | Immutable `notation.Reference` to the zone |
| `title` | Name of at most 50 characters |
| `description` | Description of at most 500 characters |
| `action` | `.Log` or `.Block` |
| `enabled` | Whether the rule applies |
| `expression` | Condition that a request must meet. It can name token configurations of the same zone |
| `selector` | The endpoints that the rule applies to. `include` lists hostnames, and `exclude` lists IDs of operations |
