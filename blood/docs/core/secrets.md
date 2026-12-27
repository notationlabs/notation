# Secrets

A credential lets you declare who needs a secret without putting its value in your infrastructure code. The app names a source. The engine requests the value when it has a write to make.

## Bind a local key

The following Worker gets an API key from the machine running deploy.

```blood [infra/shop.blood]
let key = notation.env(
    id: "api-key",
    key: "SHOP_API_KEY",
    track: .Some(.Hmac),
)
let _ = cloudflare.worker("checkout", .File("checkout.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("API_KEY", .Secret(key))],
)
```

Set `SHOP_API_KEY` in the deploy environment. For HMAC tracking, also set the same private `NOTATION_TRACK_KEY` on every machine that plans or deploys this stage. In a Blood Worker, read `cloudflare.text("API_KEY")` from a handler that needs `cloudflare.Env`.

**Use a secret binding for the credential.** A plain text or JSON binding can appear in plans and state.

## Decide when to update

| Strategy | When to use it |
| --- | --- |
| `track: .Some(.Hmac)` | All deployers have the same tracking key |
| `track: .Some(.Scrypt)` | A generated, high-entropy secret needs a stable revision |
| `version: .Some("v2")` | An environment variable has a version you manage yourself |
| No version or tracking on a local source | The value should be sent on every deploy |

The state record contains a revision and a credential marker. Changing the revision causes a write to the consumers. If you manage a version yourself, change it each time you change the value.

## Use a secret manager

Use `notation.dotenv` for an existing key in a file. A deployment shared across machines can use the [1Password](../providers/1password/sources.md) or [Infisical](../providers/infisical/sources.md) client. Install the source package and `@notation/cli` together so every deployer can load them.

A plan may contact the source to compare revisions. A failed source read can stop the deployment. Destroying a source record leaves the original value in the secret manager.

## Rotate a credential

Some resources issue a credential once. A [Cloudflare account token](../providers/cloudflare/secrets.md) is an example. If a new consumer needs the value later, deploy can rotate the token and update every consumer. Check the rotation in the plan, including any uses outside Notation that will lose access.

When a provider only supports manual rotation, use [`--credential`](../cli/deploy.md) with an environment variable. For a token used to open the deployment database itself, configure the [state client](./state.md) before the app runs.
