# Infisical

Read shared secrets from Infisical into Blood infrastructure during `--live` plans and deploys. Secret values stay out of state, plans, and error output while upstream changes trigger updates on downstream consumers.

## Install the client

Install `@notation/infisical` alongside `@notation/cli` in your project's Node workspace:

```sh [Terminal]
@pm.add("@notation/infisical")
```

Notation Deploy loads `@notation/infisical` through the workspace client when running `--live` commands.

## Bind a shared secret

Declare a credential source with `notation.infisical`, passing the Infisical project ID, environment slug, folder path, and secret key. Then bind the credential with `.Secret(...)` on a Cloudflare [Worker](../cloudflare/workers.md) or an AWS [Lambda](../aws/lambda.md):

::code-group

```blood [infra/webhooks.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let signing_key = notation.infisical(
        id: "webhook-key",
        project_id: "your-infisical-project-id",
        environment: "dev",
        path: "/orders",
        key: "WEBHOOK_KEY",
        track: .Some(.Hmac),
    )

    let api = notation.cloudflare.worker("api", .File("index.mjs"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("WEBHOOK_KEY", .Secret(signing_key))],
    )
}
```

```blood [infra/webhooks.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let signing_key = notation.infisical(
        id: "webhook-key",
        project_id: "your-infisical-project-id",
        environment: "dev",
        path: "/orders",
        key: "WEBHOOK_KEY",
        track: .Some(.Hmac),
    )

    checkout.add_env([("WEBHOOK_KEY", .Secret(signing_key))])
}
```

::

A Worker handler with `notation.cloudflare.Env` reads `notation.cloudflare.text("WEBHOOK_KEY")`. A Lambda handler with `notation.aws.Env` reads `notation.aws.Env.get("WEBHOOK_KEY")?`.

To share one secret across multiple Workers, pass the credential into Cloudflare [Secrets Store](../cloudflare/secrets.md) and bind `.StoreSecret(...)` on each Worker:

```blood [infra/webhooks.blood]
let store = notation.cloudflare.secrets_store("account-store")
let shared_key = store.secret("webhook-secret", signing_key)
api.add_bindings([("WEBHOOK_SECRET", .StoreSecret(shared_key))])
```

## Authenticate

`@notation/infisical` checks credentials in this fixed order during `plan` and `deploy`:

| Method | Environment variables |
| :--- | :--- |
| Access token | `INFISICAL_TOKEN` |
| Universal Auth | `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` and `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` |
| OIDC Auth | `INFISICAL_IDENTITY_ID` and `INFISICAL_JWT` |

Universal Auth requires both variables. For OIDC in GitHub Actions, grant `id-token: write` and set `INFISICAL_IDENTITY_ID`; you can omit `INFISICAL_JWT` and optionally set `INFISICAL_OIDC_AUDIENCE`.

```yaml [.github/workflows/deploy.yml]
jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4
      - run: notation deploy --live --stage prod
        env:
          INFISICAL_IDENTITY_ID: ${{ vars.INFISICAL_IDENTITY_ID }}
```

If no valid credential set is configured, Deploy fails and names the required environment variables.

## Use a self-hosted instance

Set `INFISICAL_DOMAIN` to point at a self-hosted Infisical instance instead of Infisical Cloud (`https://app.infisical.com`):

```sh [Terminal]
export INFISICAL_DOMAIN="https://vault.example.com/api/"
```

The client strips trailing slashes and any trailing `/api` segment while keeping subpath prefixes such as `https://example.com/infisical`.

## Track expanded and imported secrets

When a secret interpolates another secret (such as `postgres://app:${DB_PASSWORD}@db:5432/orders`), Infisical does not increment the parent secret's version when `${DB_PASSWORD}` changes. Imported secrets from another folder or environment also lack pinned versions.

Enable `track: .Some(.Hmac)` so Deploy hashes the final expanded value and updates consumers only when the resolved secret changes:

```blood [infra/database.blood]
let db_url = notation.infisical(
    id: "orders-database-url",
    project_id: "your-infisical-project-id",
    environment: "prod",
    path: "/orders",
    key: "DATABASE_URL",
    track: .Some(.Hmac), // [!code highlight]
)
```

Export the same static `NOTATION_TRACK_KEY` on every machine and CI runner that plans or deploys the stage:

```sh [Terminal]
export NOTATION_TRACK_KEY="your-shared-track-key"
```

Use `.Some(.Scrypt)` only for high-entropy generated secrets. Removing a `notation.infisical` declaration removes only its state record and leaves the secret in Infisical untouched.

## Store a managed state token

To keep a managed [state store](../../core/state.md) token in Infisical, configure `notation.SharedState` on `notation.App`:

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let location = notation.StateKey {
        project_id: "your-infisical-project-id",
        environment: "prod",
        path: "/orders",
        key: "NOTATION_STATE_TOKEN",
    }

    let app = notation.App {
        name: "orders",
        default_stage: "dev",
        state: .Some(notation.SharedState {
            name: "orders-state",
            token: .Generate(.Infisical(location)),
        }),
    }
    // ...
}
```

Run [`notation state deploy --live`](../../cli/state-deploy.md) to initialize the store. When both the store and secret are missing, Deploy creates the secret before deploying the state Worker. If Infisical requires approval for the new secret, **wait for approval before re-running the command**.

To require an existing secret from the first deploy, set `token: .Infisical(location)` instead of `.Generate(.Infisical(location))`. Once the store exists, both forms require the original token.

## Write initial secrets in stateless apps

In a stateless app, use `notation.infisical_secret` to create a missing secret on first deploy without overwriting an existing shared or imported value:

```blood [infra/webhooks.blood]
let token = notation.infisical_secret(
    .Random(32),
    id: "client-token",
    project_id: "your-infisical-project-id",
    environment: "dev",
    path: "/orders",
    key: "CLIENT_TOKEN",
)
```

Pass `.Random(bytes)`, `.Initial(source)`, or `.Deferred` as the first argument. `notation.infisical_secret` rejects `.Value(source)` because Infisical writers only initialize missing secrets.

## Reference

### Credential functions

Both functions live in `notation`, require `notation.Infra`, and return a `notation.Credential`:

| Function | Behavior |
| :--- | :--- |
| `notation.infisical(options)` | Declares a read-only Infisical credential source |
| `notation.infisical_secret(input, options)` | Declares a write-once Infisical initializer for stateless apps |

Both functions accept `notation.Infisical`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `project_id` | Required Infisical project ID |
| `environment` | Required Infisical environment slug such as `"dev"` or `"prod"` |
| `path` | Optional folder path inside the environment |
| `key` | Required secret key name |
| `track` | Optional `Option<notation.Track>` controlling change detection |

`path` defaults to `"/"`. `track` defaults to `.None`.

- Deploy reads only shared secrets and ignores personal overrides. Imported secrets at `path` are resolved automatically.
- `notation.infisical_secret` accepts `.Random(bytes)`, `.Initial(ref)`, or `.Deferred` as `input` and refuses `.Value(ref)`.

### State token types

These types configure Infisical-backed [managed state](../../core/state.md) on `notation.App`:

| Type | Fields or variants |
| :--- | :--- |
| `notation.StateKey` | `project_id: str`, `environment: str`, `path: str`, `key: str` |
| `notation.StateToken` | `.Infisical(StateKey)` or `.Generate(StateSecret)` |
| `notation.StateSecret` | `.Infisical(StateKey)` |

`path` on `notation.StateKey` defaults to `"/"`.

### Change tracking modes

Deploy queries Infisical live on every `--live` plan and deploy, updating consumers only when the tracked revision or source parameters change:

| Mode | Behavior |
| :--- | :--- |
| `.None` | Pins secret ID and version on static secrets, re-deploys on every run for references |
| `.Some(.Hmac)` | Compares a keyed HMAC-SHA256 digest using `NOTATION_TRACK_KEY` |
| `.Some(.Scrypt)` | Compares a salted scrypt digest with no external key |

Use `.Some(.Hmac)` for arbitrary secrets, `${...}` references, and imported secrets. Use `.Some(.Scrypt)` only for high-entropy generated secrets. Leaving `track` unset on `${...}` references re-fetches the live value during retries, which can deliver different values if the secret changes mid-deploy. If an expanded value or `track` mode changes mid-deploy, Deploy aborts and prompts you to re-run.

### Errors

Missing or empty secrets fail with an error naming the key and path. Hidden secret values fail with instructions to grant read permissions. If a secret is deleted and recreated mid-deploy, Deploy aborts and prompts you to re-run. Secret values are scrubbed from error messages and stack traces.
