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

Run `notation plan` in the package directory or a subdirectory. If the same directory also has a TypeScript configuration, use `notation plan --config package.blood` to select the Blood app.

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
