# AI Gateway

Cloudflare AI Gateway sits between your application and AI providers such as OpenAI. Your application sends its requests to a gateway, and the gateway passes them on. A policy of the gateway can block requests and cap spending.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **AI Gateway Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Function | Manages |
| :--- | :--- |
| [`ai_gateway_policy`](#policies) | Which requests the gateway accepts, and how much callers can spend |
| [`ai_gateway_dynamic_route`](#dynamic-routes) | A flow that chooses a model for each request |
| [`ai_gateway_provider_key`](#provider-keys) | The key that the gateway uses for an AI provider. **Untested** |
| [`ai_gateway_dataset`](#datasets) | A saved selection of the gateway's logs |

**Blood has no function for the gateway itself yet.** Create the gateway in the Cloudflare dashboard, or with the [TypeScript resource](../../../../docs/providers/cloudflare/ai-gateway.md), and pass its ID to these functions.

## Policies

A policy decides what a gateway does with the requests that match it. This policy lets each user of the gateway `shop-chat` spend 5 US dollars a day. Call `notation.cloudflare.ai_gateway_policy` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/ai.blood]
pub fn declare_ai() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.ai_gateway_policy(
        id: "daily-cap",
        gateway_id: .Id("shop-chat"),
        policy_name: "daily-cap",
        actor: "{cf.user.email}", // ← counts the spending of each email
        condition: "true",
        resource: .{}, // ← all models and providers
        action: .Limit {
            amount: 5.0,
            technique: .NamedInterval,
            period: .Some(.Daily),
            alerts: .Some([.{ percentage: 80 }]),
        },
    )
}
```

- `action` is `.Limit`, `.Block` or `.NoLimit`. `.Block { except: .Some(true) }` blocks the requests that don't match `resource`.
- A limit with the technique `.NamedInterval` takes a `period`. The techniques `.Fixed` and `.Sliding` take a `window` in seconds. Only `.NamedInterval` accepts `alerts`.
- `resource` can list `models` and `providers`. When it has both, `providers` must have exactly one entry.

Blood checks that the members of `action` go with its variant, so `.NoLimit` can't have an `amount`. Cloudflare checks the rest when you deploy.

A new or changed policy can take up to 15 minutes to apply everywhere. Set `enabled: .Some(false)` to keep a policy without applying it.

Deploy changes a policy in place, except for its `gateway_id`. Deploy treats the count of what callers have spent as lost when it deletes a policy, so it refuses to replace one, and asks you before it deletes one.

## Dynamic routes

A dynamic route is a flow that chooses a model for each request. Your application asks for it by its name, such as `dynamic/support`:

```blood [infra/ai.blood]
pub fn declare_route() needs { notation.cloudflare.Infra } fails { std.json.Bad } {
    let _ = notation.cloudflare.ai_gateway_dynamic_route(
        id: "support",
        gateway_id: .Id("shop-chat"),
        route_name: "support",
        elements: [
            .{
                id: "start",
                type: .Start,
                outputs: std.json.Value.parse(r#"{"next":{"elementId":"small"}}"#)?,
            },
            .{
                id: "small",
                type: .Model,
                properties: .Some(.{
                    provider: .Some("openai"),
                    model: .Some("gpt-4o-mini"),
                    timeout: .Some(60000.0), // milliseconds
                    retries: .Some(1.0),
                }),
                // Cloudflare requires a fallback for each model.
                outputs: std.json.Value.parse(
                    r#"{"success":{"elementId":"end"},"fallback":{"elementId":"end"}}"#,
                )?,
            },
            .{ id: "end", type: .End, outputs: std.json.Value.parse("{}")? },
        ],
    )
}
```

Don't put a secret in `elements`, because deploy saves them in state.

**Deploy can only change `route_name`.** It refuses a change of `elements`, because that would delete the route and its saved versions. Declare a second route, move your application to it, then remove the first one. Deploy doesn't notice if someone activates another version in the Cloudflare dashboard. It asks you before it deletes a route.

## Provider keys

> **`ai_gateway_provider_key` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it.

With a provider key, the gateway adds the key of the AI provider to each request:

```blood [infra/ai.blood]
let openai_key = notation.env(id: "openai-key", key: "OPENAI_API_KEY")
let _ = notation.cloudflare.ai_gateway_provider_key(
    id: "openai",
    gateway_id: .Id("shop-chat"),
    provider_slug: "openai",
    alias: "default",
    default_config: true,
    secret: openai_key,
    secret_id: .Some(.Id("<secret ID>")),
)
```

Create the secret in the Secrets Store first, with the same key and the name `<gateway ID>_<provider slug>_<alias>`. Only `secret` can change. To rotate the key, change it in the Secrets Store, then deploy.

> **Deleting a provider key also deletes the secret from the Secrets Store**, even though you created the secret yourself. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

Deploy can't notice a key that changed outside Notation. Notation doesn't manage the `aws_role` setting of Amazon Bedrock.

## Datasets

A dataset saves a selection of the gateway's logs for evaluations. Cloudflare has deprecated datasets, and they aren't available to new accounts. This dataset selects slow requests:

```blood [infra/ai.blood]
let _ = notation.cloudflare.ai_gateway_dataset(
    id: "slow-requests",
    gateway_id: .Id("shop-chat"),
    dataset_name: "slow-requests",
    enable: true,
    filters: [.{ key: .Duration, operator: .Gt, value: [notation.value(5000u64)] }],
)
```

The entries of `value` can be text, numbers or booleans, so wrap each of them in `notation.value`.

Deploy changes everything except `gateway_id` in place.

## Interrupted deploys

When a deploy stops while it creates one of these resources, the next deploy can't look up what was made. It tries to create the resource again and prints a warning. See [Recovery](../../core/recovery.md).

For a policy, a dynamic route or a dataset, delete the extra one, whose ID isn't in your deployment. For a provider key, follow the steps below instead.

### Interrupted provider key

> **Don't delete an extra provider key before you have the key of the AI provider at hand.** Both provider keys use the same secret in the Secrets Store, because its name comes from the gateway, the provider and the alias. Deleting either provider key also deletes that secret, and requests that need it then fail.

The warning from deploy says to delete an extra resource by hand. If Cloudflare has two provider keys for the same gateway, provider and alias, do this instead:

1. Get the key from the AI provider, or from where you keep it. Cloudflare doesn't show it again.
2. In Cloudflare, delete the provider key whose ID isn't in your deployment.
3. Create the secret in the Secrets Store again, with the same name and key.
4. Send a request through the gateway, and check that the remaining provider key works.

If Cloudflare refuses the second one because the first one exists, check that the stopped deploy made the first one and that no other deployment uses it. Then get the key, delete that provider key in Cloudflare, create the secret again, and deploy.

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. If you change that variable, deploy refuses to move the resources. Set it back, or deploy to another stage. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes.

`ai_gateway_policy(options: AiGatewayPolicyOptions) -> AiGatewayPolicy` declares `cloudflare/ai-gateway/AiGatewayPolicy`. `policy_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `gateway_id` | Required, immutable `notation.Reference` to the gateway |
| `policy_name` | Required label |
| `actor` | Required. Who the policy applies to, as a template with CEL inside braces |
| `condition` | Required CEL expression over `cf` and `metadata`. The policy applies when it is true |
| `resource` | Required. The `models` and `providers` that the policy applies to |
| `action` | Required. What the policy does to matching requests |
| `enabled` | Whether the policy applies. Defaults to `true` |

`ai_gateway_dynamic_route(options: AiGatewayDynamicRouteOptions) -> AiGatewayDynamicRoute` declares `cloudflare/ai-gateway/AiGatewayDynamicRoute`. `dynamic_route_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `gateway_id` | Required, immutable `notation.Reference` to the gateway |
| `route_name` | Required name |
| `elements` | Required, immutable list. The first element has the type `.Start` |

`ai_gateway_provider_key(options: AiGatewayProviderKeyOptions) -> AiGatewayProviderKey` declares `cloudflare/ai-gateway/AiGatewayProviderKey`. `provider_key_id()` returns its ID. Everything except `secret` is immutable:

| Option | Description |
| :--- | :--- |
| `gateway_id` | Required `notation.Reference` to the gateway |
| `provider_slug` | Required. The AI provider, such as `"openai"` |
| `alias` | Required. The gateway uses `"default"` unless a request names another one |
| `default_config` | Required. Sends Cloudflare's `default_config` setting |
| `secret` | Required `notation.Credential` with the provider's key |
| `secret_id` | `notation.Reference` to the secret in the Secrets Store |
| `rate_limit`, `rate_limit_period` | Send Cloudflare's settings of the same name. The period defaults to `60` |

`ai_gateway_dataset(options: AiGatewayDatasetOptions) -> AiGatewayDataset` declares `cloudflare/ai-gateway/AiGatewayDataset`. `dataset_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `gateway_id` | Required, immutable `notation.Reference` to the gateway |
| `dataset_name` | Required name |
| `enable` | Required. Whether the dataset is on |
| `filters` | Required list of filters. Each has a `key`, an `operator` (`.Eq`, `.Contains`, `.Lt` or `.Gt`) and a list `value` |

A gateway can have 100 policies.
