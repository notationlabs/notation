# 1Password

Use `notation.one_password` to bind a field from a vault item. Both engines read the field through the same source client. Deploying the app gives the value to the consumer. Removing the declaration leaves the item in 1Password.

## Set up the client

Install `@notation/1password` alongside `@notation/cli` in the project's Node workspace. Install the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) on each machine that plans or deploys the app. The provider calls `op`.

For an interactive sign-in, unlock the 1Password app and approve the CLI request. Set `OP_ACCOUNT` if you have several accounts. An unattended runner can use `OP_SERVICE_ACCOUNT_TOKEN`. For a Connect server, supply `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN` together.

## Bind a field

Open the field in 1Password and choose **Copy Secret Reference**. A reference names the vault, item, optional section and field. IDs keep working if someone renames the item.

```blood [infra/billing.blood]
let key = notation.one_password(
    id: "stripe",
    reference: "op://Shop/Stripe/credential",
    track: .Some(.Hmac),
)
checkout.add_env([("STRIPE_KEY", .Secret(key))])
```

Here `checkout` is a [Lambda handle](../aws/lambda.md). The handler reads `aws.Env.get("STRIPE_KEY")?`. A Worker can use `home.add_bindings([("STRIPE_KEY", .Secret(key))])`. Use a [Secrets Store entry](../cloudflare/secrets.md) to share a copy between Workers.

## Track changes

Without `track`, an edit anywhere in the item changes its revision. With `.Some(.Hmac)`, the consumer updates only when the field value changes. Set the same private `NOTATION_TRACK_KEY` on every machine that works on the stage. [Tracking with scrypt](../../core/secrets.md) is appropriate for high-entropy generated secrets.

The client can read several fields of the same item in one call. A plan may prompt you to unlock the vault. If permission is refused, check access to each referenced item before retrying.

## Store the state token

To initialize a managed [state store](../../core/state.md), use an API Credential. Supply the store on `notation.App` with `state: .Some(store)`.

```blood [main.blood]
let store = notation.SharedState {
    name: "shop-state",
    token: .Generate(.ApiCredential { vault: "Shop", title: "Shop state" }),
}
```

Run [`notation state deploy --live`](../../cli/state-deploy.md) from one checkout. If the store and item are missing, Notation saves the generated token in the new item's `credential` field before creating the Worker. A second simultaneous install could create a duplicate title.

To require an existing field, use `token: .OnePassword("op://Shop/Shop state/credential")`. An existing store always needs its original token. Restore access to that token if someone loses the item.

In a stateless app, `notation.api_credential(.Random(32), id: "token", vault: "Shop", title: "Client token")` initializes an item. Use `.Initial(source)` to copy a credential on first use. The writer leaves existing values alone.
