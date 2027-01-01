# AI Gateway

Cloudflare AI Gateway sits between your application and AI providers such as OpenAI. Your application sends its requests to a gateway, and the gateway passes them on. A policy of the gateway can block requests and cap spending.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **AI Gateway Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Function | Manages |
| :--- | :--- |
| [`ai_gateway_policy`](#policies) | Which requests the gateway accepts, and how much callers can spend |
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

When a deploy stops while it creates a policy or a dataset, the next deploy can't look up what was made. It creates the resource again and prints a warning. Delete the extra one, whose ID isn't in your deployment. See [Recovery](../../core/recovery.md).

## Reference

Both functions derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. If you change that variable, deploy refuses to move the resources. Set it back, or deploy to another stage. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes.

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

`ai_gateway_dataset(options: AiGatewayDatasetOptions) -> AiGatewayDataset` declares `cloudflare/ai-gateway/AiGatewayDataset`. `dataset_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `gateway_id` | Required, immutable `notation.Reference` to the gateway |
| `dataset_name` | Required name |
| `enable` | Required. Whether the dataset is on |
| `filters` | Required list of filters. Each has a `key`, an `operator` (`.Eq`, `.Contains`, `.Lt` or `.Gt`) and a list `value` |

A gateway can have 100 policies.
