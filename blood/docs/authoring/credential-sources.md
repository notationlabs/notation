# Credential Sources

Notation Deploy passes secret references through the resource graph as opaque `notation.Credential` values so Blood infrastructure code decides where a secret lives without ever reading its plaintext. Blood includes source helpers for environment variables, dotenv files, 1Password, and Infisical, writer helpers for stateless apps, and integration with custom TypeScript source plugins via `notation.ResourceType`.

## Declare a built-in source

Switch between backends by reading `notation.Infra.stage()`. Here, `dev` reads from the process environment while other stages read from 1Password.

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

Declare one source per ID per stage, call the helper once, and pass the returned handle to every consumer that needs the secret.

::code-group

```blood [Lambda consumer]
let key = payment_key()
let checkout = runtime.checkout.lambda_with(
    env: [("PAYMENT_KEY", .Secret(key))],
)
```

```blood [Worker consumer]
let key = payment_key()
let api = runtime.api.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("PAYMENT_KEY", .Secret(key))],
)
```

::

Inside a Lambda handler requiring `notation.aws.Env`, read the secret with `notation.aws.Env.get("PAYMENT_KEY")?`. Inside a Worker handler requiring `notation.cloudflare.Env`, read it with `notation.cloudflare.text("PAYMENT_KEY")`.

| Helper | Required fields besides ID |
| :--- | :--- |
| `notation.env` | `key` |
| `notation.dotenv` | `path`, `key` |
| `notation.one_password` | `reference` |
| `notation.infisical` | `project_id`, `environment`, `key` |

All four helpers accept optional `track`. `notation.env` also accepts optional `version`, and `notation.infisical` accepts optional `path`, which defaults to `"/"`.

## Track revisions

Backends without native version numbers can detect secret changes by hashing plaintext into an opaque revision. Pass `version` on `notation.env` when you manage the version string yourself, or pass `track` as `Option<notation.Track>` to compare hashes across runs.

| Variant | Behavior |
| :--- | :--- |
| `.Hmac` | Keyed HMAC-SHA256 digest using `NOTATION_TRACK_KEY` |
| `.Scrypt` | Salted scrypt digest with no external key |

Use `.Scrypt` only for high-entropy generated secrets. Do not set both `version` and `track` on the same `notation.env` declaration – Deploy refuses that combination during graph evaluation. See [Secrets](../core/secrets.md) for default tracking behavior and rotation rules.

## Initialize secrets in stateless apps

In a [stateless app](../reference/project-config.md#stateless-mode) with `stateless: true`, writer helpers can populate a missing destination on the first deployment and reuse the existing value on later runs.

```blood [infra/local.blood]
let signing = notation.dotenv_secret(
    .Random(32),
    id: "signing",
    path: ".env",
    key: "SIGNING_KEY",
)
```

The `.Random(32)` argument generates 32 random bytes only when `.env` does not yet contain `SIGNING_KEY`. Keep `.env` out of version control and deployment archives. Stateful apps read that file with `notation.dotenv`.

| Writer | Destination |
| :--- | :--- |
| `notation.dotenv_secret` | Local dotenv file at `path` and `key` |
| `notation.api_credential` | 1Password API Credential by `vault` and `title` |
| `notation.infisical_secret` | Infisical secret by `project_id`, `environment`, `key`, and `path` |

Each writer takes a `notation.SecretInput` as its first argument.

| Variant | Effect |
| :--- | :--- |
| `.Value(ref)` | Copies the referenced credential on each deployment |
| `.Initial(ref)` | Seeds a missing destination from another credential |
| `.Random(size)` | Generates random bytes for a missing destination |
| `.Deferred` | Waits for a Worker install to supply the value |

Only `notation.dotenv_secret` accepts `.Value(ref)`. Passing `0` to `.Random(size)` is refused before apply.

When a stateless Cloudflare Worker initializes a deferred secret writer during installation, bind it with `.GenerateSecret` or `.InitialSecret` from `notation.cloudflare.Binding`:

```blood [infra/worker-secrets.blood]
let signing = notation.infisical_secret(
    .Deferred,
    id: "signing",
    project_id: "proj_orders",
    environment: "prod",
    key: "SIGNING_KEY",
)
let _ = notation.cloudflare.worker(
    "orders-api",
    .Bundle(api_bundle),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    identity: .Some(notation.Identity { name: "orders-api", owner: "orders" }),
    bindings: [
        ("SIGNING_KEY", .GenerateSecret { destination: signing, bytes: 32 }),
    ],
)
```

Providers can also issue credentials directly. For example, `notation.cloudflare.account_token` declares a `cloudflare/tokens/AccountToken` and returns `notation.credential(id, "Value")`. Managed state stores authenticate before the resource graph exists, so configure them with `notation.StateToken` rather than `notation.Credential`.

## How sources execute

For Blood apps the CLI reads built-in sources directly. Each plan, deploy or watch pass has a fresh session. A TypeScript provider uses its existing private pipe to get a value when it writes a changed binding.

- **Prefetch** – Sends sources without dependencies in one batch so vault clients can prepare sessions.
- **Read** – Computes each source's `revision` output during both plan and deploy without storing plaintext in state. Provider warnings emit as `reconciler.source.warning` events.
- **Load on write only** – Calls `load` during deploy only when a target binding's credential marker differs from the previous deployment. Unchanged Lambda environment secrets, Worker secrets, and R2 Catalog tokens are skipped.
- **Target validation** – On built-in resources, Deploy accepts credential references only in `WorkerScript.Secrets`, `R2Catalog.Token`, `SecretsStoreSecret.Value`, and `LambdaFunction.Environment.Variables`.
- **Error scrubbing** – Deploy redacts both raw and JSON-escaped secret values from provider error messages before printing or recording failures.

## Support a custom backend

Implement custom secret backends with `credentialSourceResource` in the [TypeScript Credential Sources guide](../../../docs/authoring/credential-sources.md), then wrap the exported class in Blood using `notation.ResourceType` (or `notation.StatelessType` for stateless apps) and return `.credential("value")`.

::code-group

```ts [src/vault-token.ts]
import * as v from "valibot";
import { credentialSourceResource } from "@notation/resource";

export const VaultToken = credentialSourceResource({
  type: "acme/vault/VaultToken",
  provider: "@acme/vault/resources",
})
  .defineSchema({
    namespace: { propertyType: "param", presence: "required", value: v.string() },
    key: { propertyType: "param", presence: "required", value: v.string() },
    revision: { propertyType: "computed", presence: "required", value: v.string() },
    value: { propertyType: "credential", value: v.string() },
  } as const)
  .defineOperations({
    read: async (params) => {
      const meta = await vaultClient.getMetadata(params.namespace, params.key);
      return { revision: `version:${meta.id}:${meta.version}` };
    },
    loadCredential: async (state) => {
      const [, id, version] = state.revision.split(":");
      const secret = await vaultClient.getVersion(state.namespace, state.key, Number(version));
      if (secret.id !== id) throw new Error(`${state.key} was recreated after read. Run deploy again.`);
      return secret.value;
    },
  });
```

```blood [infra/vault.blood]
@derive(std.Json)
pub struct VaultTokenConfig {
    pub namespace: str
    pub key: str
}

pub fn vault_token(id: str, namespace: str, key: str) -> notation.Credential needs { notation.Infra } {
    let tokens = notation.ResourceType {
        provider: "@acme/vault/resources",
        kind: "acme/vault/VaultToken",
    }
    let source = tokens.declare(id, VaultTokenConfig { namespace, key })
    source.credential("value")
}
```

::

Pin both an immutable secret ID and version number in `revision` so deleting and recreating a secret between `read` and `loadCredential` fails instead of silently binding the wrong value. If `read` inspects plaintext in memory before hashing, call `recordSecretValue` from `@notation/core` immediately so thrown errors never leak secret bytes.

Verify the custom source by running a live plan, deploying, and re-running after rotating the secret version – confirm that only consumers referencing the rotated handle update. See the [Credential SDK](../reference/credential-sdk.md) for exact helper signatures and [Infisical](../providers/infisical/sources.md) or [1Password](../providers/1password/sources.md) for provider-specific configuration.
