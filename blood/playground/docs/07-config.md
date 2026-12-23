# Config

The app's config is a value that `main` passes to `Infra.Program`:

```blood
pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let app = notation.App { name: "shop", default_stage: "dev" }
    provide { notation.Infra.Program(app) } { infra() }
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

## Stages

A stage is a separate copy of the app, such as `dev` or `prod`. Without `default_stage`, every command needs `--stage`. Infra code can read the stage:

```blood
let timeout: u64 = if notation.Infra.stage() == "prod" { 60 } else { 5 }
let orders = aws.queue<Order>(.{ id: "orders", visibility_timeout: .Some(timeout) })
```
