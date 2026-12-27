# Secrets

Bind a [credential](../../core/secrets.md) directly to a Worker when it only needs a private string. Use Secrets Store to share one secret across several Workers. Use an account token when the Worker itself needs permission to call Cloudflare.

## Bind a credential

```blood [infra/shop.blood]
let key = notation.env(id: "stripe", key: "STRIPE_KEY")
home.add_bindings([("STRIPE_KEY", .Secret(key))])
```

The handler needs `cloudflare.Env` and reads `cloudflare.text("STRIPE_KEY")`. Plain text bindings and the fields of a JSON binding can appear in plans and state. Keep the value in the credential until the provider writes the Worker.

## Issue an account token

Give the deploy token **Account API Tokens Edit** to issue a token and **Secrets Store Edit** to manage the shared copy. This example gives the new token permission to read KV in the current account.

```blood [infra/access.blood]
let token = cloudflare.account_token(
    id: "reader",
    policies: [
        .{ effect: .Allow, permission_groups: ["Workers KV Storage Read"], resources: [.Account] },
    ],
)
let store = cloudflare.secrets_store("store")
let copy = store.secret("copy", token.clone())
let _ = cloudflare.worker("api", .File("index.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("TOKEN", .Secret(token)), ("STORED", .StoreSecret(copy))],
)
```

Use the permission group names from Cloudflare. Notation resolves names to IDs. Select `.Account` for this account, `.All(resource)` for a named scope or `.Within { parent, resources }` for a set of child resources. You can restrict the token with `request_ip`, `not_before` and `expires_on`.

## Read the shared copy

A Blood handler reads `cloudflare.store_secret("STORED")`. A JavaScript Worker calls `await env.STORED.get()`. Each Worker that needs the shared secret can bind `.StoreSecret(copy)`. For a secret you already have, pass its credential to `store.secret` in place of the account token.

Cloudflare returns an account token's value once. If a new consumer needs it later, the plan reports a rotation. Deploy rolls the token and updates the consumers together. **The previous value stops working**, including any copies outside Notation.

Destroy removes the declared tokens and secrets. The account's shared store stays in place.

## Initialize a stateless Worker

For a stateless installation, a deferred writer can receive a generated token when a Worker first takes ownership.

```blood [infra/login.blood]
let token = notation.dotenv_secret(.Deferred, id: "access", path: ".env", key: "TOKEN")
let _ = cloudflare.worker("login", .File("index.mjs"),
    identity: .Some(.{ name: "shop-preview", owner: "shop" }),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    previews_enabled: .Some(false),
    bindings: [("TOKEN", .GenerateSecret { destination: token, bytes: 32 })],
)
```

Keep `.env` untracked and ignored by Git. The writer stores the generated value for the client that needs to call the Worker. Use `.InitialSecret(source)` to take an existing initial value instead.
