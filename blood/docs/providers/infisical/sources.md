# Infisical

A Blood app can read a shared Infisical secret when planning or deploying. The provider resolves imported secrets at the requested path and ignores personal overrides.

## Authenticate

Install `@notation/infisical` alongside `@notation/cli` in the project's Node workspace. Both engines use the same client. The client checks these credentials in order.

| Method | Variables |
| --- | --- |
| Access token | `INFISICAL_TOKEN` |
| Universal Auth | `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` and `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` |
| OIDC | `INFISICAL_IDENTITY_ID` and `INFISICAL_JWT` or a GitHub Actions job with `id-token: write` |

For OIDC you can set `INFISICAL_OIDC_AUDIENCE`. For a self-hosted instance, set `INFISICAL_DOMAIN` to its API URL.

## Bind a shared secret

Use the project ID, environment slug, folder and key from Infisical. The path defaults to `/`.

```blood [infra/webhooks.blood]
let signing_key = notation.infisical(
    id: "webhook-key",
    project_id: project.clone(),
    environment: "dev",
    path: "/shop",
    key: "WEBHOOK_KEY",
    track: .Some(.Hmac),
)
home.add_bindings([("WEBHOOK_KEY", .Secret(signing_key.clone()))])
```

A [Worker](../cloudflare/workers.md) with `cloudflare.Env` reads `cloudflare.text("WEBHOOK_KEY")`. A [Lambda](../aws/lambda.md) can use `add_env` with the same binding. Keep the credential out of plain text and JSON parameters.

To share one [Secrets Store](../cloudflare/secrets.md) copy, declare it before binding the Workers.

```blood [infra/webhooks.blood]
let store = cloudflare.secrets_store("store")
let webhook = store.secret("webhook", signing_key)
home.add_bindings([("STORED_KEY", .StoreSecret(webhook))])
```

## Track an expanded value

By default a static secret's revision follows its ID and version. For a secret containing `${...}` references, the expanded value can change even when the original version stays the same. Without tracking, the provider sends these values again on every deploy.

Use `track: .Some(.Hmac)` and the same private `NOTATION_TRACK_KEY` on each deployer for imported or expanded secrets. Use `.Some(.Scrypt)` only for high-entropy generated values. If the pinned value changes during deploy, run the command again after checking the change.

Removing the source from the graph deletes its state record. The Infisical secret stays in place.

## Store the state token

Give a [managed state store](../../core/state.md) a separate shared secret.

```blood [main.blood]
let location = notation.StateKey {
    project_id: project.clone(),
    environment: "dev",
    path: "/shop",
    key: "NOTATION_STATE_TOKEN",
}
let state = notation.SharedState {
    name: "shop-state",
    token: .Generate(.Infisical(location)),
}
```

Pass `state: .Some(state)` to `notation.App`. Run [`notation state deploy --live`](../../cli/state-deploy.md) to initialize the store. If the store and secret are missing, Notation creates the secret first. Wait for any required approval before retrying. Use `token: .Infisical(location)` to require an existing secret from the start.

In a stateless app, `notation.infisical_secret` accepts `.Random(32)` or `.Initial(source)` for a missing secret. The writer leaves an existing shared or imported value alone.
