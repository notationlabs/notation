# Project Config Reference

A Blood project for Notation Deploy uses `package.blood` to select its entry module. That entry function builds a `notation.App` value and passes it to `notation.Infra.Program`, which emits the manifest consumed by every CLI command.

## Config schema

`notation.App`, `notation.SharedState`, `notation.StateToken`, `notation.StateSecret`, and `notation.StateKey` are defined in `namespace notation`:

```blood [packages/notation/manifest.blood]
@derive(std.Json, Eq)
pub struct App {
    pub name: str
    pub default_stage: str = ""
    pub stateless: bool = false
    pub state: Option<SharedState> = .None
    pub typescript_cli: str = "node_modules/.bin/notation"
}

@derive(std.Json, Eq)
pub struct SharedState {
    pub name: str = ""
    pub url: str = ""
    pub token: StateToken = .Project
}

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

`notation.App` accepts five fields:

| Field | Description |
| :--- | :--- |
| `name` | Application identifier checked against name-safety rules |
| `default_stage` | Fallback stage when `--stage` and `NOTATION_STAGE` are unset |
| `stateless` | Selects stateless provider drivers with no deployment store |
| `state` | Optional `notation.SharedState` configuring remote state |
| `typescript_cli` | Path to `@notation/cli` for [features that use Node.js](../cli/overview.md#nodejs-companion-features) |

`name` is required. `default_stage` defaults to `""`, which makes `--stage` mandatory. `stateless` defaults to `false`. `state` defaults to `.None`, selecting local SQLite for live deployments. `typescript_cli` defaults to `"node_modules/.bin/notation"`.

`notation.SharedState` accepts three fields:

| Field | Description |
| :--- | :--- |
| `name` | Managed Cloudflare Worker name used during provisioning |
| `url` | Pinned HTTPS origin of the state coordinator |
| `token` | `notation.StateToken` reference resolved before opening state |

Leave `url` empty until `notation state deploy --live` creates the managed store, then pin the deployed origin in `main.blood`. For an external store, supply both `url` and a readable `token` source. Only the reference to the secret enters the manifest.

### Token sources

`notation.StateToken` specifies where the state client resolves the coordinator token before the resource graph exists:

| Variant | Resolution source |
| :--- | :--- |
| `.Project` | Credential reference declared in a TypeScript project config |
| `.Env(name)` | Environment variable in the deployer process |
| `.Dotenv { path, key }` | Key inside a dotenv file relative to the app directory |
| `.OnePassword(reference)` | Secret reference in 1Password |
| `.Infisical(key)` | Secret fetched from Infisical using `StateKey` |
| `.Generate(secret)` | Secret created once during managed store provisioning |

`notation.StateSecret` accepts `.Dotenv { path, key }`, `.ApiCredential { vault, title }`, and `.Infisical(key)` as generation destinations. `notation.StateKey` serializes its fields with camelCase JSON keys and defaults `path` to `"/"`. State tokens are separate from [application credentials](./credential-sdk.md).

### Validation rules

Deploy validates `App`, `SharedState`, and declared resources during graph collection and CLI startup:

- **Name safety** – Both `app.name` and the resolved `stage` must pass `is_name_safe`; empty stages fail with a missing-stage error.
- **Stateless state conflict** – Setting `stateless: true` while `state` is `.Some(...)` fails graph validation.
- **Stateless resource markers** – Resources setting `writer`, `identity`, or `driver` fail outside a stateless app; custom-provider resources without `driver` fail inside a stateless app.
- **Worker identity and secrets** – In a stateless app, every `WorkerScript` requires an `identity` with `name` and `owner`. In a stateful app, `InitialSecret` and `GenerateSecret` are refused.
- **Unpinned shared state** – Every command except `compile`, `graph`, `viz`, `dashboard`, `state deploy`, and `deploy` fails if `state.url` is empty. When `deploy --live` runs interactively in a non-CI terminal with an empty `state.url`, the CLI prompts before creating or connecting to the store.
- **Managed provisioning** – `notation state deploy --live` requires `state` to be `.Some` with a non-empty `name`.
- **Custom provider collisions** – Naming a custom `provider` for a built-in resource type fails startup.

## Name safety

`app.name`, `app.default_stage`, and `--stage` must satisfy `is_name_safe` in the CLI:

| Rule | Requirement |
| :--- | :--- |
| Characters | Lowercase ASCII letters, digits, and single hyphens |
| Length | `1` to `32` characters |
| Hyphens | Cannot start with `-`, end with `-`, or contain `--` |

Deploy joins the two names with a colon to form the deployment identifier, such as `orders:prod`. Forbidding `--` keeps app and stage segments unambiguous inside generated cloud names. See [Physical Names Reference](./physical-names.md) for resource ID rules.

## Project discovery

Without `--config`, the native CLI walks upward from the working directory:

```text [discovery order]
1. <dir>/notation.config.ts or <dir>/package.blood exists -> project root is <dir>
2. <dir>/package.json exists without either file -> stops walk in <dir>
3. Filesystem root reached -> stays in the caller directory
```

When both `notation.config.ts` and `package.blood` exist in the same directory, `notation.config.ts` takes precedence unless `--config package.blood` is passed.

Passing `--config <path>` checks that the file exists and executes a child CLI process in the config file's parent directory, rewriting `--config` to the bare filename. Package paths, handler entries, archive sources, and `typescript_cli` resolve relative to that app directory.

| Path or variable | Resolution base |
| :--- | :--- |
| `typescript_cli` | App directory containing `package.blood` |
| `NOTATION_DATABASE_PATH` | Caller working directory when relative |
| `.notation/workflows.db` | App directory when `NOTATION_DATABASE_PATH` is unset |
| `.notation/fake/<app>--<stage>.json` | App directory for dry runs without `--live` |

`NOTATION_DATABASE_PATH` equal to `:memory:` passes through unchanged. If `node_modules` contains pnpm symlinks inside the package root, the Blood loader refuses symlinks under the source directory; move Blood sources to a subdirectory such as `blood/` and set `src: "blood"` in `package.blood`.

## Stage resolution

`notation.Infra.Program` and the CLI resolve the active stage in strict order:

1. **CLI flag** – `--stage <name>` passes the stage via `NOTATION_STAGE`.
2. **Environment variable** – `NOTATION_STAGE` overrides `app.default_stage`.
3. **App default** – If `NOTATION_STAGE` is unset, `run_open` reads `app.default_stage`.
4. **Missing stage** – If both are empty, `declared()` fails the command.

### Reading active deployment

Infrastructure code reads the resolved app and stage from `notation.Infra`:

```blood [infra/orders.blood]
let app = notation.Infra.app()
let stage = notation.Infra.stage()
```

Both operations are safe during planning and deployment. The CLI also accepts `--engine blood` or `--engine typescript` on live `plan`, `deploy`, `destroy`, and `watch` commands.

## Stateless mode

Setting `stateless: true` with `state: .None` selects stateless provider drivers that inspect the destination on each deploy:

| Command | Behavior |
| :--- | :--- |
| `compile` | Builds declaration and handler artifacts without cloud calls |
| `graph` | Serves the manifest graph |
| `viz` | Prints a diagram URL |
| `deploy` | Runs stateless deployment when `--live` is passed |
| `watch` | Re-deploys on edits when `--live` is passed |

`plan`, `destroy`, `dashboard`, and `state deploy` fail for stateless apps. Stateless `deploy` and `watch` reject `--credential`, `--replace`, `--override-loss-protection`, `--no-drift-detection`, and `--concurrency`. See [Stateless providers](../authoring/resources.md#use-a-stateless-driver) for driver setup.
