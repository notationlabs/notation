# Secrets

Manage Cloudflare Secrets Store entries and account API tokens in Blood, and bind credentials into [Workers](./workers.md) without writing plaintext secret values into state, plans, or error output.

Grant `CLOUDFLARE_API_TOKEN` **Secrets Store: Edit** for `notation.cloudflare.secrets_store` and `Store.secret`, and **Account API Tokens: Edit** for `notation.cloudflare.account_token` (see [Cloudflare Overview](./overview.md)).

## Choose a secret binding

Cloudflare supports three secret flows in Notation Deploy (see [Secrets](../../core/secrets.md)):

- **Direct Worker secret** – Bind a `notation.Credential` with `.Secret(cred)` on a Worker. The handler needs `notation.cloudflare.Env` and reads `notation.cloudflare.text("NAME")`. Best for credentials used by a single Worker.
- **Secrets Store entry** – Store a `notation.Credential` in the account's shared store via `store.secret(...)` and bind `.StoreSecret(stored)` to one or more Workers. The handler reads `notation.cloudflare.store_secret("NAME")`. Best for secrets shared across Workers.
- **Account API token** – Mint a scoped Cloudflare API token with `notation.cloudflare.account_token(...)`, then pass the returned `notation.Credential` to `.Secret(...)` or `store.secret(...)`.

Plain text and JSON bindings appear in plans and state. Always pass credentials through `.Secret(...)` or `store.secret(...)`.

## Bind a direct secret

Declare a credential source such as `notation.env`, [1Password](../1password/sources.md), or [Infisical](../infisical/sources.md), and bind it to a Worker:

```blood [infra/secrets.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let stripe_key = notation.env(
        id: "stripe-key",
        key: "STRIPE_KEY",
        track: .Some(.Hmac),
    )

    let api = notation.cloudflare.worker("api", .File("index.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("STRIPE_KEY", .Secret(stripe_key))],
    )
}
```

Use `api.add_bindings([("STRIPE_KEY", .Secret(stripe_key))])` to attach secret bindings after declaring a Worker.

## Share a secret through Secrets Store

Cloudflare permits one Secrets Store per account, shared across every app and stage in that account. Call `notation.cloudflare.secrets_store(id)` to adopt the existing store or create `default_secrets_store`, then declare individual entries with `store.secret(...)`.

```blood [infra/secrets.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let store = notation.cloudflare.secrets_store("account-store")
    let webhook_key = notation.env(
        id: "webhook-key",
        key: "WEBHOOK_KEY",
        track: .Some(.Hmac),
    )
    let shared_webhook = store.secret("webhook-secret", webhook_key)

    let _ = notation.cloudflare.worker("api", .File("index.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("WEBHOOK_SECRET", .StoreSecret(shared_webhook))],
    )
}
```

A Blood Worker handler reads the binding with `notation.cloudflare.store_secret("WEBHOOK_SECRET")`. A JavaScript Worker calls `await env.WEBHOOK_SECRET.get()`.

- Secrets Store never returns secret values on read, so dashboard edits to a secret's value are not detected as drift. Deleting a secret outside Deploy shows up in `notation plan --live` and recreates it on deploy.
- After writing a secret, Deploy waits up to 30 seconds for Cloudflare to move it from `pending` to `active` before deploying Workers that bind it.
- [`notation destroy --live`](../../cli/destroy.md) deletes declared secrets and leaves the shared account store in place.
- `store.secret(...)` creates `"workers"`-scoped secrets. Container registry pull credentials require `"containers"` scope and must be provisioned outside `Store.secret` (see [Containers](./containers.md)).

## Provision an account API token

`notation.cloudflare.account_token` mints an account-owned Cloudflare API token with permission policies, optional IP filters, and optional UTC validity bounds. Pass the returned credential into a Worker secret or a Secrets Store entry.

```blood [infra/tokens.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let store = notation.cloudflare.secrets_store("account-store")
    let expires = (try std.time.parse_rfc3339("2028-01-01T00:00:00Z")).ok()
    let starts = (try std.time.parse_rfc3339("2026-01-01T00:00:00Z")).ok()

    let reader = notation.cloudflare.account_token(
        id: "kv-reader",
        policies: [
            .{
                effect: .Allow,
                permission_groups: ["Workers KV Storage Read"],
                resources: [.Account],
            },
        ],
        request_ip: .Some(.{
            allowed: ["198.51.100.0/24"],
            denied: ["198.51.100.99/32"],
        }),
        expires_on: expires,
        not_before: starts,
    )

    let shared = store.secret("kv-reader-secret", reader.clone())
    let _ = notation.cloudflare.worker("api", .File("index.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [
            ("READER_TOKEN", .Secret(reader)),
            ("SHARED_READER_TOKEN", .StoreSecret(shared)),
        ],
    )
}
```

Keep these operational behaviors in mind when managing account tokens:

- **In-place updates** – Changing policies, IP conditions, or timestamps updates the token in place without changing its `TokenId` or secret value. Omitting `request_ip`, `expires_on`, or `not_before` clears those fields in Cloudflare.
- **Fixed timestamps** – Always pass fixed UTC timestamps instead of calling the current clock, or every deploy updates the token. Creating a token with an `expires_on` in the past fails before calling Cloudflare.
- **Automatic rotation** – Cloudflare returns a token's value only when creating or rotating it. If a new deploy needs the value for a new consumer or after a crash, Deploy rotates the token and updates every consumer together. **The previous token value stops working immediately**, including any copies outside Deploy. [Replacing the token](#replace-a-token-instead-of-renewing-it) is safer.
- **Unknown create outcome** – Cloudflare allows duplicate token names, so Deploy never guesses ownership after a lost create response. If a create fails with an unknown outcome, check the Cloudflare dashboard for an unused token with the generated name and delete it before retrying if it is not the tracked `TokenId`.
- **No manual `--credential`** – `notation deploy --credential` rejects account tokens because they rotate automatically.

### Replace a token instead of renewing it

When `notation plan --live` shows `new value for Value` for a token, deploy will renew it. The old value then stops working at once, before deploy has given the new one to every resource. If a resource fails to update or delete, it has no access until a later deploy succeeds.

Until deploy does this by itself, it is safer to replace the token in that deploy:

```sh [Terminal]
notation plan --live --replace kv-reader
notation deploy --live --replace kv-reader@<instanceHash>
```

Deploy creates a new token, gives its value to the resources that use it, and deletes the old token at the end. The old value works until then. If the deploy fails before the end, the old token stays, and a later deploy deletes it.

Check these before you replace a token:

- **The token's ID and generated name change.** R2's S3 access keys use the token's ID, so update them if you copied them somewhere else. Copies of the value outside the deployment stop working when deploy deletes the old token.
- **A new token can take up to a minute to work.**
- **Settings made in the dashboard aren't copied.** The new token has only the limits that are in your code.

## Initialize a stateless Worker

In a stateless app, bind a deferred credential writer so the Worker receives a generated secret the first time it takes ownership:

```blood [infra/login.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let token = notation.dotenv_secret(
        .Deferred,
        id: "access",
        path: ".env",
        key: "TOKEN",
    )

    let _ = notation.cloudflare.worker("login", .File("index.mjs"),
        identity: .Some(.{ name: "orders-preview", owner: "orders" }),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        previews_enabled: .Some(false),
        bindings: [("TOKEN", .GenerateSecret { destination: token, bytes: 32 })],
    )
}
```

Keep `.env` untracked and ignored by Git. If installation stops after saving the value, retry with the same file. The writer reuses the saved value. Only `.GenerateSecret` can initialise a `.Deferred` writer. Give the writer a single binding.

Use `.InitialSecret(source)` to copy an existing credential on first install. For both initial binding types the Worker inherits the secret during later code changes. If the serving version lacks the binding or its revision, restore the original version before retrying. To propagate changes from a source, use `.Secret(source)` with [change tracking](../../core/secrets.md#external-sources-change-tracking).

## Reference

### Secrets Store

`notation.cloudflare.secrets_store(id)` requires `notation.cloudflare.Infra` and returns a `notation.cloudflare.Store` wrapping `{ id: notation.Id }`. Calling `store.secret(id, value)` requires `notation.Infra` and returns a `notation.cloudflare.StoredSecret` wrapping `{ id: notation.Id }`.

| Function | Behavior |
| :--- | :--- |
| `notation.cloudflare.secrets_store(id)` | Adopts the account store or creates `default_secrets_store` |
| `store.secret(id, value)` | Creates or updates a `"workers"`-scoped secret in the store |

`value` must be a `notation.Credential` resolving to between `1` and `65536` UTF-8 bytes. Generated secret names are capped at `255` characters (see [Physical Names](../../core/physical-names.md)).

### Account tokens

`notation.cloudflare.account_token(options)` accepts `notation.cloudflare.AccountToken`, requires `notation.cloudflare.Infra`, and returns a `notation.Credential`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `policies` | Required non-empty `Vec<Policy>` granting or denying permissions |
| `request_ip` | Optional `Option<RequestIp>` restricting caller IP ranges |
| `expires_on` | Optional `Option<std.time.Timestamp>` UTC expiry time |
| `not_before` | Optional `Option<std.time.Timestamp>` UTC start time |

`request_ip`, `expires_on`, and `not_before` default to `.None`. Generated token names are capped at `120` characters. Timestamps must be UTC RFC 3339 strings ending in `Z`, truncated to whole seconds before sending to Cloudflare.

### Policy types

These types configure `notation.cloudflare.account_token`:

| Type | Fields |
| :--- | :--- |
| `Policy` | `effect: Effect`, `permission_groups: Vec<str>`, `resources: Vec<TokenResource>` |
| `Effect` | `.Allow` or `.Deny` |
| `TokenResource` | `.Account`, `.All(str)`, or `.Within { parent, resources }` |
| `RequestIp` | `allowed: Vec<str>` and `denied: Vec<str>` |

- Pass exact case-sensitive Cloudflare permission group names such as `"Workers Scripts Write"` or `"Workers KV Storage Read"`. Deploy resolves names to IDs using the policy's resource scopes.
- If a permission group name exists at multiple scopes, split the policy so each `Policy` targets one resource kind.
- `.Account` scopes to `com.cloudflare.api.account.<accountId>` with `"*"`. `.Within` requires a non-empty `resources` list.
- `allowed` and `denied` in `RequestIp` default to `[]`. Empty lists impose no IP restriction and are omitted.

### Token drift

`notation plan --live` checks the token name, `policies`, and `request_ip` for drift and reconciles changes on the next deploy. Removed `expires_on` or `not_before` values and disabled token statuses are not reported as drift. A token deleted outside Deploy is recreated and rotated across all consumers.
