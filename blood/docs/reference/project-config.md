# Project config reference

The Blood package selects the entry point. The value given to `notation.Infra.Program` selects the deployment. See [Project config](../core/project-config.md) for a complete entry point.

## Project lookup

With `--config`, the CLI runs in the named file's directory. Use `package.blood` to select a Blood app. Other config filenames select TypeScript.

Without the flag, the native CLI searches the current folder and its parents for `notation.config.ts` or `package.blood`. A `package.json` without either file stops the search. When both files are in the same directory, TypeScript takes precedence.

Package paths, handler entries, archive sources and `typescript_cli` are relative to the app directory. A relative `NOTATION_DATABASE_PATH` stays relative to the caller's directory.

## notation.App

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | `str` | Required app name |
| `default_stage` | `str` | Used without `--stage`. An empty string makes the flag mandatory. |
| `stateless` | `bool` | Defaults to false. Set true to use stateless drivers. |
| `state` | `Option<notation.SharedState>` | Defaults to `.None`. A stateful app then uses local SQLite for live operations. |
| `typescript_cli` | `str` | Executable for the TypeScript engine and services. Defaults to `node_modules/.bin/notation`. |

Both app and stage take 1 to 32 lowercase ASCII letters, digits or hyphens. A hyphen must come between two letters or digits. The deployment ID joins the two names with a colon.

## notation.SharedState

| Field | Meaning |
| --- | --- |
| `name` | Name for provisioning a managed Cloudflare Worker |
| `url` | Pinned HTTPS origin of the coordinator, without a path, query or fragment |
| `token` | A `notation.StateToken` that the state client resolves before opening the deployment |

For a managed store start with `name` and an initial token destination. Pin `url` after [state deploy](../cli/state-deploy.md). For an existing external store give its origin and a token source. Keep the source accessible on every machine that deploys.

## Token sources

| Value | Reads from |
| --- | --- |
| `.Env("STORE_TOKEN")` | The deployer's environment |
| `.Dotenv { path: ".env", key: "STORE_TOKEN" }` | A project file |
| `.OnePassword("op://Shop/State/credential")` | A 1Password field |
| `.Infisical(key)` | A `notation.StateKey` with `project_id`, `environment`, `key` and optional `path` (default `"/"`) |
| `.Generate(destination)` | A secret created once during provisioning |
| `.Project` | The credential defined by a TypeScript project's state config |

`notation.StateSecret` accepts `.Dotenv { path, key }`, `.ApiCredential { vault, title }` or `.Infisical(key)` as a generation destination. A state token is separate from [application credentials](./credential-sdk.md).

## Stateless apps

Set `stateless: true` and omit the store. The driver has to locate its target by identity. Compile, graph and viz can inspect the app. Deploy and watch require `--live`. A stateless app has no plan, destroy, dashboard, state references or tracked replacement targets. See [Stateless providers](../authoring/resources.md#use-a-stateless-driver).
