# Config

The app's config is a value that `main` passes to `Infra.Program`:

```blood
pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    provide {
        notation.Infra.Program(notation.App { name: "shop", default_stage: "dev" })
    } { infra() }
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

A stage is a separate copy of the app, such as `dev` or `prod`. Infra code can read it:

```blood
let timeout = if notation.Infra.stage() == "prod" { 60 } else { 5 }
let orders = aws.queue<Order>(.{ id: "orders", visibility_timeout: timeout })
```
