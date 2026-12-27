# Project config

A Blood app starts at the entry in `package.blood`. Its `main` function gives Notation an app name, a default stage and the providers to use while the app declares resources.

## Choose an entry point

In the shop, the path to the Notation package is relative to `blood/examples/shop`.

```blood [package.blood]
Package {
    name: "shop"
    entry: "shop.main"
    deps: [Dep { name: "notation", source: .Path { path: "../../packages/notation" } }]
}
```

Run `notation plan` in the package directory or a subdirectory.

## Keep both languages in the same project

You can put `package.blood` beside `notation.config.ts`. Keep the Blood sources in their own directory. Blood checks every file under `src` and refuses symbolic links, including the ones pnpm creates under `node_modules`.

For example, install the matching `@notation/blood` and `@notation/cli` packages in a TypeScript project and run `pnpm exec notation-build-tools`. The command builds the native tools in `.notation/sdk/bin` and copies the SDK sources into the workspace. Include the app, the generated function packages and the SDK.

```blood [workspace.blood]
Workspace { members: [".", ".notation/*", ".notation/sdk/packages/notation"] }
```

Set `src` to the directory containing `main.blood` and the rest of the Blood code.

```blood [package.blood]
Package {
    name: "shop"
    src: "blood"
    entry: "shop.main"
    deps: [Dep { name: "notation" }]
}
```

Use `blood/main.blood` for the entry point. In this layout, omit `typescript_cli` from `notation.App`. The default points to the project's `node_modules/.bin/notation`. Paths to handlers, credentials and the SQLite database still start at the directory containing `package.blood`.

Keep the same app name, stage and store in both declarations. Use the native executable to compare them.

```sh [Terminal]
.notation/sdk/bin/notation plan --live --config notation.config.ts --stage dev
.notation/sdk/bin/notation plan --live --config package.blood --stage dev
.notation/sdk/bin/notation plan --live --config package.blood --stage dev --engine typescript
```

Without `--config`, the CLI chooses TypeScript when both files are present. See [Moving from TypeScript](./moving-from-typescript.md) before deploying.

## Provide the services

The shop declares AWS and Cloudflare resources in `infra()`.

```blood [main.blood]
namespace shop

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { cloudflare.NoAccount } {
    let app = notation.App {
        name: "shop",
        default_stage: "dev",
        typescript_cli: "../../../packages/cli/dist/index.js",
    }
    provide {
        aws.Provider.Program,
        cloudflare.Provider.Program,
        notation.Infra.Program(app),
    } {
        infra()
    }
}
```

- `notation.Infra.Program` collects declarations and produces the graph.
- `aws.Provider.Program` lets the app declare AWS resources.
- `cloudflare.Provider.Program` reads `CLOUDFLARE_ACCOUNT_ID`. Even a local plan needs a value when you provide this layer. Use `local` for a local exercise.
- `typescript_cli` points from this package to the TypeScript CLI in the checkout. A starter uses `../node_modules/.bin/notation` instead.

An AWS-only app can omit `cloudflare.Provider.Program`. A Cloudflare store configured on `App` uses its own state client.

## Pick a stage

A stage is an independent deployment of the app. Set `default_stage` for ordinary development and pass `--stage prod` when you want the production deployment. Without a default, give the stage on the command line.

Infrastructure code can vary the settings by stage.

```blood [infra/shop.blood]
let seconds: u64 = if notation.Infra.stage() == "prod" { 120 } else { 60 }
let orders = Orders.queue_with(visibility_timeout: .Some(seconds))
```

Use 1–32 lowercase letters, digits and single hyphens for app and stage names. Start and finish with a letter or digit.

## Choose where the records live

The shop uses local SQLite for live deployments. Set `state: .Some(store)` to [share state](./state.md) between machines. Use `stateless: true` for a bootstrap app that can manage its targets without a deployment database.

See [Project config reference](../reference/project-config.md) for every field.
