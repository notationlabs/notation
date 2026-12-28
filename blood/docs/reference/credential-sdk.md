# Credential SDK

Notation Deploy keeps plaintext secrets out of infrastructure code using opaque `notation.Credential` handles. Source constructors require `notation.Infra`, declare a credential source node in the manifest, and return a handle to its `value` field that consumers bind to environment variables, Worker secrets, or Secrets Store entries.

## Credential handles

`notation.Credential` wraps a `$$credential` reference pointing to a producer resource ID and credential field name:

```blood [blood/packages/notation/credentials.blood]
@derive(std.Json, Eq)
pub struct Credential {
    @std.Json(rename: "$$credential")
    pub of: OutputOf
}

pub fn credential(resource: str, name: str) -> Credential
```

Use `ref.credential(field)` on a `notation.ResourceRef` or `notation.StatelessRef` when an installed provider issues its own credentials, or call `notation.credential(resource, name)` directly when authoring native provider bindings. Keep credential names distinct from ordinary output names, and pass credentials whole (never inside `notation.Joined` text or `.map()` callbacks).

## Revision tracking

Unversioned sources accept `track: Option<notation.Track>` to compute scoped revision digests without persisting plaintext secrets:

```blood [blood/packages/notation/credentials.blood]
@derive(std.Json, Copy, Eq)
@std.Json(rename_all: "camelCase")
pub enum Track {
    Hmac
    Scrypt
}
```

| Variant | Behavior |
| :--- | :--- |
| `.Hmac` | Computes a keyed HMAC-SHA256 digest using `NOTATION_TRACK_KEY` |
| `.Scrypt` | Computes a salted scrypt digest with no extra key |

Use `.Scrypt` only for high-entropy generated secrets. Use `.Hmac` with a stable shared `NOTATION_TRACK_KEY` for arbitrary or low-entropy secrets so revisions stay deterministic across machines and CI runs.

## Read sources

All four source functions need `notation.Infra` and return `notation.Credential`:

```blood [blood/packages/notation/credentials.blood]
pub struct Env {
    pub id: str
    pub key: str
    pub version: Option<str> = .None
    pub track: Option<Track> = .None
}

pub struct Dotenv {
    pub id: str
    pub path: str
    pub key: str
    pub track: Option<Track> = .None
}

pub struct OnePassword {
    pub id: str
    pub reference: str
    pub track: Option<Track> = .None
}

pub struct Infisical {
    pub id: str
    pub project_id: str
    pub environment: str
    pub path: str = "/"
    pub key: str
    pub track: Option<Track> = .None
}
```

| Function | Resource type |
| :--- | :--- |
| `notation.env(options)` | `std/sources/Env` |
| `notation.dotenv(options)` | `std/sources/Dotenv` |
| `notation.one_password(options)` | `1password/secrets/OnePasswordSecret` |
| `notation.infisical(options)` | `infisical/secrets/InfisicalSecret` |

`notation.env` refuses combining `version` and `track` on the same source. When using `version`, update it whenever the environment variable's value changes. Reading credential sources requires `--live`; local preview runs without `--live` fail immediately.

## Binding credentials

Pass a `notation.Credential` into AWS Lambda environment variables or Cloudflare Worker bindings:

```blood [infra/shop.blood]
let key = notation.env(
    id: "payments", key: "PAYMENT_KEY", version: .Some("v3"),
)
checkout.add_env([("PAYMENT_KEY", .Secret(key))])
```

On AWS Lambda, use `notation.aws.Variable.Secret(cred)`. On Cloudflare Workers, use one of the binding variants below:

| Binding variant | Behavior |
| :--- | :--- |
| `.Secret(cred)` | Binds a Worker secret updated on deploy |
| `.InitialSecret(cred)` | Sets a stateless Worker secret once on initial ownership |
| `.GenerateSecret { destination, bytes }` | Generates random bytes for a deferred writer during stateless install |
| `.StoreSecret(stored)` | Binds a `notation.cloudflare.StoredSecret` from Secrets Store |

`InitialSecret` and `GenerateSecret` are valid only in stateless apps (`notation.App.stateless = true`).

### Cloudflare-issued credentials

Two Cloudflare helpers declare provider-managed credentials and return handles directly:

| Helper | Resource type |
| :--- | :--- |
| `notation.cloudflare.secrets_store(id)` | `cloudflare/secrets-store/SecretsStore` |
| `store.secret(id, cred)` | `cloudflare/secrets-store/SecretsStoreSecret` |
| `notation.cloudflare.account_token(options)` | `cloudflare/tokens/AccountToken` |

`account_token` accepts `id`, `policies` (each with `effect`, `permission_groups`, and `resources` using `.Account`, `.All(name)`, or `.Within { parent, resources }`), optional `request_ip` (`allowed` / `denied`), `expires_on`, and `not_before`. It returns `notation.credential(id, "Value")`.

## Stateless secret writers

Stateless apps can write secrets to external destinations using `notation.SecretInput`:

```blood [blood/packages/notation/credentials.blood]
pub enum SecretInput {
    Value(Credential)
    Initial(Credential)
    Random(u64)
    Deferred
}

pub struct ApiCredential {
    pub id: str
    pub vault: str
    pub title: str
}
```

| Variant | Behavior |
| :--- | :--- |
| `.Value(cred)` | Copies the credential on every deploy |
| `.Initial(cred)` | Writes the credential only when the destination is missing |
| `.Random(bytes)` | Generates random bytes when the destination is missing |
| `.Deferred` | Receives a value later during stateless Worker installation |

Only `dotenv_secret` accepts `.Value(cred)`; passing `.Value(cred)` to `api_credential` or `infisical_secret` records a refusal on `notation.Infra`. Passing `0` bytes to `.Random(bytes)` or `notation.random_value(size)` also refuses during evaluation.

| Writer function | Destination options |
| :--- | :--- |
| `notation.dotenv_secret(input, options)` | `Dotenv` with `id`, `path`, `key`, and optional `track` |
| `notation.api_credential(input, options)` | `ApiCredential` with `id`, `vault`, and `title` |
| `notation.infisical_secret(input, options)` | `Infisical` with `id`, `project_id`, `environment`, `key`, and optional `path` and `track` |

All three writers set `writer: true` on the emitted `notation.Resource` and fail manifest validation if used in a stateful app.

## State store tokens

A managed or remote `notation.SharedState` store needs its authentication token before graph evaluation starts. Configure `notation.SharedState.token` with `notation.StateToken`:

```blood [blood/packages/notation/manifest.blood]
@derive(std.Json, Eq)
pub enum StateToken {
    Project
    Env(str)
    Dotenv { path: str, key: str }
    OnePassword(str)
    Infisical(StateKey)
    Generate(StateSecret)
}

@derive(std.Json, Eq)
pub enum StateSecret {
    Dotenv { path: str, key: str }
    ApiCredential { vault: str, title: str }
    Infisical(StateKey)
}

@derive(std.Json, Eq)
@std.Json(rename_all: "camelCase")
pub struct StateKey {
    pub project_id: str
    pub environment: str
    pub path: str = "/"
    pub key: str
}
```

Application `notation.Credential` handles cannot open the state store that tracks them. `.Generate(destination)` initializes the token once when creating a managed Cloudflare state store Worker.

## Override and scrubbing rules

When a consumer needs a non-rotatable credential whose value is not held in memory, pass `--credential` on `plan --live` and `deploy --live`:

```text [Target format]
--credential <id>.<name>=<ENV_VAR>          (valid on plan --live)
--credential <id>.<name>@<hash>=<ENV_VAR>   (required on deploy --live)
```

- **Mutual exclusion** – Passing `--credential` and `--replace` for the same resource ID fails before any provider call.
- **Replacement guard** – If a drift read or resolved output forces replacement or recreation of a resource targeted by `--credential`, Deploy fails with a `PlanError`.
- **Source warnings and notices** – Warnings emitted during credential reads stream as `reconciler.source.warning` events; informational messages stream as `reconciler.source.notice`.
- **Error scrubbing** – Provider fault messages on `create` and `update` pass through `scrub_fault` before logging or returning to the terminal, replacing recorded secret values so plaintext secrets do not leak in diagnostics.
