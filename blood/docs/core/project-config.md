# Project Config

A Blood project for Notation Deploy uses `package.blood` to point at its entry module. That entry function builds a `notation.App` value describing the app name, default stage, and state storage, then passes it to `notation.Infra.Program`.

## Entry point

Projects scaffolded with `create-notation --blood` place the Blood package in `app/` and declare both `app/` and the generated SDK packages in `workspace.blood`:

::code-group

```blood [app/package.blood]
Package {
    name: "starter"
    entry: "starter.main"
    deps: [Dep { name: "notation" }]
}
```

```blood [workspace.blood]
Workspace {
    members: ["app", "app/.notation/*", ".notation/sdk/packages/notation"]
}
```

::

Run `notation plan --live` from the project root using your package manager's `notation` script, or invoke `.notation/sdk/bin/notation` from inside `app/`.

## App configuration

`app/main.blood` constructs `notation.App` and provides `notation.Infra.Program(app)` alongside each cloud provider layer your infrastructure uses:

```blood [app/main.blood]
namespace starter

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let store = notation.SharedState {
        name: "todos-state",
        token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
    }
    let app = notation.App {
        name: "todos",
        default_stage: "dev",
        state: .Some(store),
        typescript_cli: "../node_modules/.bin/notation",
    }
    provide { aws.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

| Field | Description |
| :--- | :--- |
| `name` | Short lowercase identifier for the application |
| `default_stage` | Stage used when `--stage` is omitted |
| `stateless` | Uses stateless provider drivers with no deployment store |
| `state` | Optional `notation.SharedState` for shared deployments |
| `typescript_cli` | Path to the `@notation/cli` executable for dashboard and state access |

`name` is required. Leaving `default_stage` empty makes `--stage` required on every CLI invocation. `stateless` defaults to `false`, `state` defaults to `.None` (local SQLite for live deploys), and `typescript_cli` defaults to `"node_modules/.bin/notation"`.

## Naming constraints

Both `name` and stage names accept 1 to 32 lowercase ASCII letters, digits, or single hyphens (`a-z`, `0-9`, `-`), with no leading, trailing, or double hyphens (`--`). Physical cloud names join values with `--` in `<app>--<stage>--<base>-<instance>` format, so forbidding double hyphens prevents collisions across apps and stages.

## Deployment stages

Deploy isolates each environment as `<app>:<stage>`, such as `todos:prod`. Pass `--stage` to target another environment without editing `main.blood`:

```sh [Terminal]
@pm.run("notation", "plan --live --stage prod")
```

> [!CAUTION]
> **A new `name` creates a separate deployment**
>
> Resources created under the previous app name keep running in your cloud account. Run `notation destroy --live` while `name` still matches the old deployment before renaming it.

### Reading the active stage

Infrastructure code can call `notation.Infra.stage()` to adjust settings per stage:

::code-group

```blood [infra/orders.blood (AWS)]
let seconds: u64 = if notation.Infra.stage() == "prod" { 1_209_600 } else { 3_600 }
let orders = Orders.queue_with(message_retention_period: .Some(seconds))
```

```blood [infra/cache.blood (Cloudflare)]
let app = notation.Infra.app()
let stage = notation.Infra.stage()
let cache = cloudflare.kv_namespace(
    id: "orders-cache",
    title: "$app--$stage--orders-cache",
)
```

::

## Provider layers

Include only the provider layers your infrastructure declares inside `provide { ... }`:

| Layer | Description |
| :--- | :--- |
| `notation.Infra.Program(app)` | Collects declarations and emits the deployment manifest |
| `aws.Provider.Program` | Enables `aws.Infra` resource declarations |
| `cloudflare.Provider.Program` | Reads `CLOUDFLARE_ACCOUNT_ID` and enables `cloudflare.Infra` declarations |

An AWS-only app can omit `cloudflare.Provider.Program`. A managed Cloudflare state store on `notation.App` uses its own state client and does not require `cloudflare.Provider.Program` unless your infrastructure also declares Cloudflare resources.

## State storage

Live deploys use local SQLite at `.notation/workflows.db` when `state` is `.None`, or a [managed Cloudflare state store](./state.md) when `state` is `.Some(store)`. Switching from SQLite to a shared store does not migrate prior records.

Set `stateless: true` and leave `state` unset only for bootstrap or stateless apps whose drivers identify targets directly without a deployment store.

## Keep both languages in the same project

You can keep `package.blood` beside an existing `notation.config.ts`. Place the Blood source files in their own directory such as `blood/` because Blood refuses symbolic links under `src`, including symlinks created by package managers under `node_modules`.

Install matching `@notation/blood` and `@notation/cli` packages, then build the native CLI and copy the SDK into `.notation/sdk`:

```sh [Terminal]
pnpm exec notation-build-tools
```

Update `workspace.blood` and `package.blood` to point `src` at `blood/`:

::code-group

```blood [workspace.blood]
Workspace { members: [".", ".notation/*", ".notation/sdk/packages/notation"] }
```

```blood [package.blood]
Package {
    name: "shop"
    src: "blood"
    entry: "shop.main"
    deps: [Dep { name: "notation" }]
}
```

::

Put your Blood entry module at `blood/main.blood`. In this layout, you can omit `typescript_cli` from `notation.App` because the default `"node_modules/.bin/notation"` resolves relative to the directory containing `package.blood`. Handler paths, credentials, and the default SQLite path also resolve from that directory.

Keep the same app name, stage, and state store in both configs, then compare plans side by side:

```sh [Terminal]
.notation/sdk/bin/notation plan --live --config notation.config.ts --stage dev
.notation/sdk/bin/notation plan --live --config package.blood --stage dev
.notation/sdk/bin/notation plan --live --config package.blood --stage dev --engine typescript
```

When `--config` is omitted and both files sit in the same directory, the CLI selects `notation.config.ts`.

## Multiple configs

Pass `--config` to target a specific `package.blood` or TypeScript config file from anywhere in a repository:

```sh [Terminal]
.notation/sdk/bin/notation deploy --live --config apps/orders/package.blood --stage staging
```

Without `--config`, the CLI walks upward from the current directory until it finds `notation.config.ts` or `package.blood`, stopping at the first `package.json` directory if neither file is present.
