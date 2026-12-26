# Config

The app's config is a value that `main` passes to `Infra.Program`:

```blood
pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { cloudflare.NoAccount } {
    let app = notation.App { name: "shop", default_stage: "dev" }
    provide {
        aws.Provider.Program,
        cloudflare.Provider.Program,
        notation.Infra.Program(app),
    } {
        infra()
    }
}
```

There is no config file. The CLI finds the program through `entry` in `package.blood`:

```blood
Package {
    name: "shop"
    entry: "shop.main"
    deps: [Dep { name: "notation", source: .Path { path: "../../packages/notation" } }]
}
```

## Providers

Infra code says which providers it uses:

```blood
pub fn infra() needs { aws.Infra, cloudflare.Infra } {
```

If you declare a KV namespace without `cloudflare.Infra`, the code doesn't compile. `main` provides `aws.Provider.Program` and `cloudflare.Provider.Program` for them.

`cloudflare.Provider.Program` reads the account from `CLOUDFLARE_ACCOUNT_ID`, and `notation plan` stops if it isn't set.

## Stages

A stage is a separate copy of the app, such as `dev` or `prod`. Without `default_stage`, every command needs `--stage`. Infra code can read the stage:

```blood
let timeout: u64 = if notation.Infra.stage() == "prod" { 60 } else { 5 }
let orders = Orders.queue_with(visibility_timeout: .Some(timeout))
```

## Shared state

By default the live CLI keeps the deployment in SQLite. To use an existing state store, give the app its HTTPS origin and the name of the variable that holds the token.

```blood
let store = notation.SharedState {
    url: "https://state.example.com",
    token_env: "SHOP_STATE_TOKEN",
}
let app = notation.App {
    name: "shop",
    default_stage: "dev",
    state: .Some(store),
    typescript_cli: "../../node_modules/.bin/notation",
}
```

`typescript_cli` points to the TypeScript CLI from `@notation/cli`. It defaults to `node_modules/.bin/notation`. It connects to the store and keeps the deployment locked while Blood calls the providers. Install it outside the Blood package if your package manager creates symbolic links.

For an app written in TypeScript, the CLI reads the store and its token source from `notation.config.ts`. Run `notation state deploy --live` there to provision or upgrade a managed store. This runs the TypeScript provisioner and can write the store's URL into the config.

Both versions use the same app name and stage to find the deployment. An unavailable store stops the command. Changing where an app keeps state doesn't move its records.
