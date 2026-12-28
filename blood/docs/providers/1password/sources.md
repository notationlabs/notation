# 1Password

Read fields from 1Password items into Blood infrastructure during `--live` plans and deploys. Secret values stay out of state, plans, and error output, and removing a declaration leaves the item untouched in 1Password.

## Install the client

Install the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) (`op`) on every machine and CI runner that executes `plan` or `deploy`. Then install `@notation/1password` alongside `@notation/cli` in your project's Node workspace:

```sh [Terminal]
@pm.add("@notation/1password")
```

Notation Deploy invokes `op` through `@notation/1password` during `--live` commands.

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

When using the 1Password desktop app, `op` prompts for approval once per terminal session. Deploy fetches all items at the start of `plan` and `deploy`, so you see at most one prompt before any cloud resource changes. If nobody approves within 60 seconds, the command fails with an authorization timeout.

## Run in CI with a service account

Create a 1Password service account, grant access to the vaults your references use, and export `OP_SERVICE_ACCOUNT_TOKEN` in your workflow:

```yaml [.github/workflows/deploy.yml]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: 1password/install-cli-action@v1
      - run: notation deploy --live --stage prod
        env:
          OP_SERVICE_ACCOUNT_TOKEN: ${{ secrets.OP_SERVICE_ACCOUNT_TOKEN }}
          NOTATION_TRACK_KEY: ${{ secrets.NOTATION_TRACK_KEY }}
```

A service account cannot read `Personal`, `Private`, `Employee`, or default `Shared` vaults, so a reference that works locally can fail in CI. Each `plan` and `deploy` calls `op` once per item, subject to your plan's hourly and daily service account read limits.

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

If one or more items cannot be fetched, `plan` and `deploy` fail at the start and list each failing source. Secret values are scrubbed from `op` error output.

If an item is deleted and recreated with the same name during a deploy, or if an item changes mid-deploy without `track`, Deploy aborts because `op` cannot fetch historical item versions. Re-run `deploy` to pick up the current value.
