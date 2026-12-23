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
let orders = aws.queue<Order>(.{ id: "orders", visibility_timeout: .Some(timeout) })
```
