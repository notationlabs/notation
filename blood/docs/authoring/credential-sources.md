# Declare a credential source

A source gives a consumer a credential handle. A function that declares one can decide how to locate a secret for the current stage without ever receiving the value.

## Pick a source by stage

This example uses a developer's environment for `dev` and a field in 1Password elsewhere.

```blood [infra/payments.blood]
pub fn payment_key() -> notation.Credential needs { notation.Infra } {
    let stage = notation.Infra.stage()
    if stage == "dev" {
        return notation.env(id: "payment-key", key: "PAYMENT_KEY")
    }
    notation.one_password(
        id: "payment-key",
        reference: "op://Payments/$stage/credential",
    )
}
```

Use one source declaration per ID in the stage. Call the function once and reuse the result. For example, give checkout a binding.

```blood [infra/shop.blood]
let key = payment_key()
let checkout = runtime.checkout.lambda_with(
    env: [("PAYMENT_KEY", .Secret(key))],
)
```

A handler that needs `aws.Env` can call `aws.Env.get("PAYMENT_KEY")?`. For a Worker use the same `.Secret(key)` in `bindings` and read it with `cloudflare.text`. See [Secrets](../core/secrets.md) for tracking changes.

## Create a value once

A [stateless app](../reference/project-config.md#stateless-apps) can write an initial value when the destination is empty. For a per-developer secret, generate it in the app's ignored environment file. A stateful app reads that value with `notation.dotenv`.

```blood [infra/local.blood]
let signing = notation.dotenv_secret(.Random(32),
    id: "signing", path: ".env", key: "SIGNING_KEY",
)
```

The number is the count of random bytes. Subsequent deployments use the existing key. Keep the file out of version control and deployment archives. To write to a managed destination, see [Infisical](../providers/infisical/sources.md) or [1Password](../providers/1password/sources.md).

## Support a different backend

Define how to read revisions and load values in the [TypeScript source SDK](../../../docs/authoring/credential-sources.md). In Blood, wrap the exported source class in a [resource declaration](./resources.md) and return its `.credential("value")` if the provider calls that credential `value`. Run a plan with the package installed, deploy, and repeat with a changed revision. Check that only the expected consumers update.

See the [credential SDK](../reference/credential-sdk.md) for input types, writers and tracking choices.
