# API Shield

Cloudflare API Shield protects the APIs of a zone. A token configuration says where a request has its JSON Web Token (JWT) and which keys sign it. A token validation rule then logs or blocks a request without a valid token. A schema describes the requests that an API expects, and a label groups its endpoints.

> **These resources are Untested.** Notation hasn't run them against Cloudflare, so they only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ApiShieldTokenRule`](#token-validation-rule) | A rule that checks the JWTs of requests | **Untested** |
| [`ApiShieldTokenConfiguration`](#token-configuration) | Where a request has its JWT, and the keys that sign it | **Untested** |
| [`ApiShieldSchema`](#schema) | An OpenAPI document of the requests to expect | **Untested** |
| [`ApiShieldUserLabel`](#label) | A label for endpoints | **Untested** |

Cloudflare recommends custom rules of its Web Application Firewall (WAF) for new policies. It still supports token validation rules.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with the **Domain API Gateway** permission on the zone, or **Account API Gateway** on the account (see [Cloudflare Overview](./overview.md)).

## Token configuration

Your login service signs each token with a private key. Cloudflare needs the public key to check the signature. Declare it with `apiShield.ApiShieldTokenConfiguration` from `@notation/cloudflare/resources`:

```ts [infra/api-tokens.ts]
import { apiShield } from "@notation/cloudflare/resources";

export const tokens = new apiShield.ApiShieldTokenConfiguration("tokens:api", {
  config: {
    ZoneId: "<zone ID>",
    Title: "Tokens of our login",
    Description: "Signed by login.example.com",
    TokenType: "JWT",
    TokenSources: ['http.request.headers["authorization"][0]'],
    Keys: [
      {
        kid: "login-2027",
        kty: "EC",
        alg: "ES256",
        crv: "P-256",
        x: "<x of the public key>",
        y: "<y of the public key>",
      },
    ],
  },
});
```

**Only public keys work.** A symmetric key (`kty: "oct"`, `HS256`, `HS384` and `HS512`) is a secret, and deploy can't protect a secret inside a list. So `Keys` refuses its member `k`, and Cloudflare refuses a symmetric key without it. Never put the private members of a key, such as `d`, in your code.

Deploy changes everything except `ZoneId` and `TokenType` in place. **A change of `Keys` replaces the whole list in Cloudflare**, including keys that someone added in the dashboard. To rotate a key, add the new one, sign new tokens with it, and remove the old one once its tokens have expired.

If one deploy changes `Keys` and another parameter, it makes two calls. If the second call fails, deploy again.

Deploy deletes a configuration without asking. Cloudflare then no longer checks its tokens, so first change each rule that names it.

## Token validation rule

Declare a rule with `apiShield.ApiShieldTokenRule`. It names the ID of a token configuration, which is the output `TokenConfigurationId`:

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

If a deploy stops while it creates a rule, a token configuration or a schema, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Schema

A schema is an OpenAPI 3.0 document, as JSON or YAML. Cloudflare compares the requests to your API with it:

```ts [infra/api-schema.ts]
import { readFileSync } from "node:fs";

export const schema = new apiShield.ApiShieldSchema("schema:api", {
  config: {
    ZoneId: "<zone ID>",
    SchemaName: "shop-api-v1",
    Kind: "openapi_v3",
    Source: readFileSync("openapi.json", "utf8"), // ← saved in state
    ValidationEnabled: true,
  },
});
```

Resolve references to other files first, because Cloudflare doesn't follow them. It checks only the endpoints that are saved in Endpoint Management. **Notation saves `Source` in state as plain text**, so leave real passwords and tokens out of the examples in the document.

Deploy changes only `ValidationEnabled` in place. To upload a new version of the document, declare a second schema and deploy, and then remove the first one. Deploy doesn't notice if the live document differs from your code.

**A delete removes the document**, and its endpoints lose their validation. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it.

## Label

A label marks endpoints, such as the ones that handle payments:

```ts [infra/api-labels.ts]
export const payments = new apiShield.ApiShieldUserLabel("label:payments", {
  config: {
    ZoneId: "<zone ID>",
    UserLabelName: "payments",
    Description: "Endpoints that handle a payment",
  },
});
```

**Notation doesn't manage which endpoints have the label.** Choose them in the dashboard. Cloudflare has a call of its own for them, so an update of the label shouldn't change them. Deleting the label removes it from all of its endpoints, and deploy does that without asking.

Deploy changes `Description` and `Metadata` in place, and clears one that you remove from your code. It refuses a new name, and refuses to create a label that exists already.

## Reference

`apiShield.ApiShieldTokenConfiguration` outputs `TokenConfigurationId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `Title` | Name of at most 50 characters |
| `Description` | Description of at most 500 characters |
| `TokenType` | Immutable. `"JWT"` |
| `TokenSources` | 1 to 4 expressions that find the token in a header or a cookie. Cloudflare uses the first valid token |
| `Keys` | 1 to 64 public keys, of which Cloudflare allows 16 by default. An RSA key has `{ kid, kty, alg, n, e }`, and an EC key `{ kid, kty, alg, crv, x, y }` |

`apiShield.ApiShieldSchema` outputs `SchemaId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `SchemaName` | Immutable name |
| `Kind` | Immutable. `"openapi_v3"` |
| `Source` | Immutable. The OpenAPI document |
| `ValidationEnabled` | Whether Cloudflare checks requests with the schema. A Free zone can have 5 enabled schemas of 200 KiB together |

`apiShield.ApiShieldUserLabel` has no outputs:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `UserLabelName` | Required, immutable name |
| `Description` | Description |
| `Metadata` | Any JSON value |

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
