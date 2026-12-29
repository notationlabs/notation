# Secrets

Pass a credential reference to a resource. Notation records a version marker in state. Plan can read a secret to check its revision or to verify that a replacement can use it. Deploy loads the value when it checks a replacement or needs to send the secret to a provider.

## External sources

External credential sources read secrets from your environment, local file, or secret manager without managing their upstream lifecycle. Removing a credential source from your Blood code deletes only its state record, never the secret at the source.

Declare a source and bind it with `.Secret(...)` on a Cloudflare Worker or AWS Lambda.

::code-group

```blood [infra/secrets.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let stripe_key = notation.env(
        id: "stripe-key",
        key: "STRIPE_KEY",
    )
    let _ = runtime.checkout.lambda_with(
        id: .Some("checkout"),
        env: [("STRIPE_KEY", .Secret(stripe_key))],
    )
}
```

```blood [infra/secrets.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let stripe_key = notation.env(
        id: "stripe-key",
        key: "STRIPE_KEY",
    )
    let _ = notation.cloudflare.worker("checkout", .File("checkout.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("STRIPE_KEY", .Secret(stripe_key))],
    )
}
```

::

Export the variable in the shell that runs plan or deploy:

```sh [Terminal]
export STRIPE_KEY="sk_test_..."
notation deploy --live
```

Pass the reference whole. Plain text or JSON bindings can appear in plans and state, and putting a credential inside `notation.all`, `.map`, or `notation.Joined` fails validation. Reading credential sources requires `--live`.

### Change tracking

Because Deploy never writes secret values to state, `notation.env` and `notation.dotenv` decide whether downstream consumers need to update from `track` or `version`:

| Option | Behavior |
| :--- | :--- |
| `track: .None` | Re-deploys consumers on every run |
| `track: .Some(.Hmac)` | Compares a keyed HMAC-SHA256 hash using `NOTATION_TRACK_KEY` |
| `track: .Some(.Scrypt)` | Compares a slow salted hash with no extra key |
| `version: .Some("release-3")` | Uses the declared string as the revision without reading the variable |

Omitting both `track` and `version` defaults to `.None`. Use `.Scrypt` only for high-entropy generated secrets. The `version` option is available on `notation.env` and cannot be combined with `track`.

To update consumers only when the secret changes, enable HMAC tracking:

```blood [infra/secrets.blood]
let stripe_key = notation.env(
    id: "stripe-key",
    key: "STRIPE_KEY",
    track: .Some(.Hmac), // [!code highlight]
)
```

HMAC tracking requires `NOTATION_TRACK_KEY` on every machine and CI runner that plans or deploys the stage. Set the same static key everywhere:

```sh [Terminal]
export NOTATION_TRACK_KEY="your-shared-track-key"
```

When you rotate secrets by bumping an explicit revision, pass `version` instead of `track`:

```blood [infra/secrets.blood]
let webhook_token = notation.env(
    id: "webhook-token",
    key: "WEBHOOK_TOKEN",
    version: .Some("release-3"),
)
```

Bump `version` each time the value changes. Checking the revision alone does not read the variable. A replacement can still require the value during plan.

If a tracked environment variable or dotenv key is missing, Notation can reuse a recorded revision with a warning. Without a recorded revision the read fails. Restore the value before deploying a new or changed binding.

### Credentials for replacements

A version tells Notation whether a binding has changed. It cannot supply the secret for a new instance. **Make the value available to both plan and deploy**, even when the version stays the same.

For a definite replacement, Notation checks the sources for the resource and any dependents it must recreate. Deploy checks before changing cloud resources. If the check fails, restore access to the source named in the error and retry. For example, set the missing environment variable on the machine running the command. Changing the version won't restore the value.

If a source depends on a resource that this deploy creates or replaces, Notation waits for its outputs. That check can fail after changes have started. If drift or a newly resolved output forces a replacement during deploy, Notation checks the affected dependents before deleting them.

### Secret managers and files

Use `notation.dotenv` to read an existing key from a file. For deployments shared across machines and CI, use [1Password](../providers/1password/sources.md) or [Infisical](../providers/infisical/sources.md):

```blood [infra/secrets.blood]
let local_key = notation.dotenv(
    id: "local-stripe-key",
    path: ".env.local",
    key: "STRIPE_KEY",
    track: .Some(.Hmac),
)

let shared_key = notation.one_password(
    id: "prod-stripe-key",
    reference: "op://Orders/Stripe/credential",
    track: .Some(.Hmac),
)
```

The Blood engine reads dotenv files directly, calls `op` for 1Password and uses curl for Infisical. The starter ignores `.env`. Add `.env.local` to `.gitignore` if you use the path above.

### Writable credentials

Use a [stateless writer](../authoring/credential-sources.md#initialize-secrets-in-stateless-apps) to save a secret in a dotenv file, 1Password or Infisical. Generate a webhook key in `.env.local` only if it does not exist yet:

```blood [infra/secrets.blood]
let webhook = notation.dotenv_secret(
    .Random(32),
    id: "webhook-key",
    path: ".env.local",
    key: "WEBHOOK_KEY",
)
```

Keep destination files untracked and ignored by Git. Run `git init` if the project is outside a repository. Use a regular file without symlinks or hard links. See [stateless Worker secrets](../providers/cloudflare/secrets.md#initialize-a-stateless-worker) for initial bindings.

## Minted credentials

Resources that generate credentials on creation – such as `notation.cloudflare.account_token` in [Cloudflare Secrets](../providers/cloudflare/secrets.md) – return a `notation.Credential` handle just like external sources:

```blood [infra/tokens.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let store = notation.cloudflare.secrets_store("account-store")
    let deploy_token = notation.cloudflare.account_token(
        id: "receipts-token",
        policies: [
            .{
                effect: .Allow,
                permission_groups: ["Workers Scripts Write"],
                resources: [.Account],
            },
        ],
    )
    let _ = store.secret("receipts-token-secret", deploy_token)
}
```

Deploy holds the minted value in memory while writing consumers and saves only an opaque version marker in state. On a later deploy in a new process, if a consumer needs the credential again:

- **External sources** – Reload the secret automatically under the same version.
- **Rotatable resources** – Issue a fresh value via rotation and update affected consumers.
- **Non-rotatable resources** – Fail pre-flight validation and print ready-to-run `--credential` and `--replace` commands (see [Recovery](./recovery.md#manual-credentials)).

Check planned rotations carefully because external systems using an older rotated token lose access.

If a later change forces a rotation, Blood refreshes consumers it already deployed and then their readers. A failed refresh blocks its readers while independent repairs continue. A repair can recreate a blocking dependent but stops if it would have to rotate another credential. **Fix the reported error and deploy again promptly.** Until then, a consumer can still use the revoked value.

## Where credentials are accepted

| Resource | Allowed target |
| :--- | :--- |
| Cloudflare Worker script | Secret bindings in `Secrets` |
| AWS Lambda function | String entries in `Environment.Variables` |
| Cloudflare R2 catalog | The catalog `Token` field |
| Cloudflare Secrets Store secret | The secret `Value` field |

The Blood engine rejects credential references in other fields of built-in resources. Installed providers declare their own credential fields.
