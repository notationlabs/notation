# API Shield

Cloudflare API Shield protects the APIs of a zone. A token validation rule checks the JSON Web Token (JWT) of each request, and logs or blocks a request that fails the check.

> **These resources are Untested.** Notation hasn't run them against Cloudflare, so they only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`api_shield_token_rule`](#token-validation-rule) | A rule that checks the JWTs of requests | **Untested** |
| [`api_shield_schema`](#schema) | An OpenAPI document of the requests to expect | **Untested** |

Cloudflare recommends custom rules of its Web Application Firewall (WAF) for new policies. It still supports token validation rules.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with the **Domain API Gateway** permission on the zone, or **Account API Gateway** on the account (see [Cloudflare Overview](./overview.md)).

## Token validation rule

First add a token configuration in the Cloudflare dashboard, because `notation.cloudflare` has no function for one. It says where a request has its token and which keys sign it. Then declare the rule. Call `notation.cloudflare.api_shield_token_rule` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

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

## Schema

A schema is an OpenAPI 3.0 document, as JSON or YAML. Cloudflare compares the requests to your API with it:

```blood [infra/api_schema.blood]
pub fn declare_schema(document: str) needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.api_shield_schema(
        id: "shop-api",
        zone_id: .Id("<zone ID>"),
        name: "shop-api-v1",
        kind: .OpenapiV3,
        source: document, // ← saved in state
        validation_enabled: true,
    )
}
```

Resolve references to other files first, because Cloudflare doesn't follow them. It checks only the endpoints that are saved in Endpoint Management. **Notation saves `source` in state as plain text**, so leave real passwords and tokens out of the examples in the document.

Deploy changes only `validation_enabled` in place. To upload a new version of the document, declare a second schema and deploy, and then remove the first one. Deploy doesn't notice if the live document differs from your code.

**A delete removes the document**, and its endpoints lose their validation. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it.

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

`api_shield_schema(options: ApiShieldSchemaOptions) -> ApiShieldSchema` declares `cloudflare/api-shield/ApiShieldSchema`. `schema_id()` returns its ID. Every option is required, and all except `validation_enabled` are immutable:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `zone_id` | `notation.Reference` to the zone |
| `name` | Name |
| `kind` | `.OpenapiV3` |
| `source` | The OpenAPI document |
| `validation_enabled` | Whether Cloudflare checks requests with the schema |
