# 1Password

Read fields from 1Password items into Blood infrastructure during `--live` plans and deploys. Secret values stay out of state, plans, and error output, and removing a declaration leaves the item untouched in 1Password.

## Install the client

Install the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) (`op` v2) on every machine and CI runner that executes `plan` or `deploy`. Blood calls `op` directly. Install `@notation/1password` alongside `@notation/cli` for TypeScript declarations or `--engine typescript`.

## Bind a vault field

In 1Password, select the field and choose **Copy Secret Reference**. References follow the format `op://<vault>/<item>/[<section>/]<field>`, where each segment can be a name or an ID. IDs continue to work if someone renames the item or creates a duplicate title.

Declare the source with `notation.one_password` and bind it with `.Secret(...)` on an AWS [Lambda](../aws/lambda.md) or a Cloudflare [Worker](../cloudflare/workers.md):

::code-group

```blood [infra/billing.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let stripe_key = notation.one_password(
        id: "stripe-key",
        reference: "op://Orders/Stripe/credential",
        track: .Some(.Hmac),
    )

    checkout.add_env([("STRIPE_KEY", .Secret(stripe_key))])
}
```

```blood [infra/billing.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let stripe_key = notation.one_password(
        id: "stripe-key",
        reference: "op://Orders/Stripe/credential",
        track: .Some(.Hmac),
    )

    let api = notation.cloudflare.worker("api", .File("index.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("STRIPE_KEY", .Secret(stripe_key))],
    )
}
```

::

A Lambda handler with `notation.aws.Env` reads `notation.aws.Env.get("STRIPE_KEY")?`. A Worker handler with `notation.cloudflare.Env` reads `notation.cloudflare.text("STRIPE_KEY")`. To share one secret across multiple Workers, pass the credential into Cloudflare [Secrets Store](../cloudflare/secrets.md).

## Track field changes

1Password tracks one version number for an entire item. Without `track`, editing an unrelated field or renaming the item updates every consumer bound to that item.

Set `track: .Some(.Hmac)` so Deploy hashes the field value and updates consumers only when that field changes:

```blood [infra/billing.blood]
let stripe_key = notation.one_password(
    id: "stripe-key",
    reference: "op://Orders/Stripe/credential",
    track: .Some(.Hmac), // [!code highlight]
)
```

Export the same static `NOTATION_TRACK_KEY` on every machine and CI runner that plans or deploys the stage:

```sh [Terminal]
export NOTATION_TRACK_KEY="your-shared-track-key"
```

Use `.Some(.Scrypt)` only for high-entropy generated secrets.

## Authenticate

`op` selects its authentication mode from the environment:

| Method | Environment variables |
| :--- | :--- |
| Desktop app | None required |
| Service account | `OP_SERVICE_ACCOUNT_TOKEN` |
| Connect server | `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN` |

If you are signed in to multiple 1Password accounts, set `OP_ACCOUNT` so `op` targets the right account:

```sh [Terminal]
export OP_ACCOUNT="acme.1password.com"
```

### Desktop approval prompts

Approve the first `op` request in the desktop app. The Blood engine fetches independent items up front and reuses each item for all its fields. Sources that depend on other resources can require later reads.

## Run in CI with a service account

Grant the service account access to the vaults in your references. After installing the project tools and `op`, pass the token to the deploy step.

```yaml [.github/workflows/deploy.yml]
- run: notation deploy --live --stage prod
  env:
    OP_SERVICE_ACCOUNT_TOKEN: ${{ secrets.OP_SERVICE_ACCOUNT_TOKEN }}
    NOTATION_TRACK_KEY: ${{ secrets.NOTATION_TRACK_KEY }}
```

## Store a managed state token

To keep a managed [state store](../../core/state.md) token in 1Password, configure `notation.SharedState` on `notation.App`:

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let app = notation.App {
        name: "orders",
        default_stage: "dev",
        state: .Some(notation.SharedState {
            name: "orders-state",
            token: .Generate(.ApiCredential {
                vault: "Orders",
                title: "Orders state",
            }),
        }),
    }
    // ...
}
```

Run [`notation state deploy --live`](../../cli/state-deploy.md) from a single checkout to initialize the store. When both the store and item are missing, Deploy saves the generated token in the new item's concealed `credential` field before creating the state Worker. Because 1Password allows duplicate item titles, running two initial installs simultaneously can create duplicate items.

To require an existing field from the first deploy, set `token: .OnePassword("op://Orders/Orders state/credential")`. If you lose access to the original token for an existing store, restore that token instead of generating a replacement.

## Write initial items in stateless apps

In a stateless app, use `notation.api_credential` to create a missing API Credential item without modifying existing items:

```blood [infra/auth.blood]
let token = notation.api_credential(
    .Random(32),
    id: "client-token",
    vault: "Orders",
    title: "Client token",
)
```

Pass `.Random(bytes)`, `.Initial(source)`, or `.Deferred` as the first argument. `notation.api_credential` rejects `.Value(source)` because 1Password writers only initialize missing items.

## Reference

### Credential functions

Both functions live in `notation`, require `notation.Infra`, and return a `notation.Credential`:

| Function | Behavior |
| :--- | :--- |
| `notation.one_password(options)` | Declares a read-only 1Password field source |
| `notation.api_credential(input, options)` | Declares a write-once API Credential initializer for stateless apps |

`notation.one_password` accepts `notation.OnePassword`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `reference` | Required `op://` secret reference string |
| `track` | Optional `Option<notation.Track>` controlling change detection |

`track` defaults to `.None`.

`notation.api_credential` accepts `notation.ApiCredential`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `vault` | Required 1Password vault name or ID |
| `title` | Required title for the API Credential item |

`notation.api_credential` accepts `.Random(bytes)`, `.Initial(ref)`, or `.Deferred` as `input`, refuses `.Value(ref)`, and always leaves `track` unset.

### State token types

These types configure 1Password-backed [managed state](../../core/state.md) on `notation.App`:

| Type | Variants or fields |
| :--- | :--- |
| `notation.StateToken` | `.OnePassword(str)` or `.Generate(StateSecret)` |
| `notation.StateSecret` | `.ApiCredential { vault: str, title: str }` |

### Change tracking modes

Deploy reads items live on every `--live` plan and deploy, updating consumers only when the tracked revision changes:

| Mode | Behavior |
| :--- | :--- |
| `.None` | Updates consumers whenever any part of the item changes |
| `.Some(.Hmac)` | Updates consumers when a keyed HMAC-SHA256 digest of the field changes |
| `.Some(.Scrypt)` | Updates consumers when a salted scrypt digest of the field changes |

Use `.Some(.Hmac)` with `NOTATION_TRACK_KEY` for items that people edit, and `.Some(.Scrypt)` only for high-entropy generated secrets.

### Errors

If a read fails, check the vault, item, field and account named by `OP_ACCOUNT`. The Blood engine reuses prefetched values for that run. When it has to read again, it checks the item ID and version or the tracked digest. If that check fails, verify the current value and rerun deploy.
