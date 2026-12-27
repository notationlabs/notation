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
    token: .Env("SHOP_STATE_TOKEN"),
}
let app = notation.App {
    name: "shop",
    default_stage: "dev",
    state: .Some(store),
    typescript_cli: "../../node_modules/.bin/notation",
}
```

`typescript_cli` points to the TypeScript CLI from `@notation/cli`. It defaults to `node_modules/.bin/notation`. It connects to the store and keeps the deployment locked while Blood calls the providers. Install it outside the Blood package if your package manager creates symbolic links.

For a managed store, give the Cloudflare Worker a name. This example generates the token on the first deploy and writes it to a Git-ignored file.

```blood
let store = notation.SharedState {
    name: "shop-state",
    token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
}
```

Install `@notation/cloudflare` in the project. Run `notation state deploy --live` to provision the store or upgrade its Worker. The first `notation deploy --live` can also provision a store without a URL. Plan never provisions it.

The CLI saves the URL in `main.blood` when it finds a single `notation.SharedState` literal with `name` first. For a computed declaration, add the URL it prints to the store yourself. Once pinned, the CLI can use the store without managing the Worker. A TypeScript app gets the store and token source from `notation.config.ts`.

| Token source | What it does |
|---|---|
| `.Env("KEY")` | Reads an environment variable |
| `.Dotenv { path: ".env", key: "KEY" }` | Reads an existing key |
| `.OnePassword("op://vault/item/credential")` | Reads a field from 1Password |
| `.Infisical(.{ project_id: "project", environment: "dev", key: "KEY" })` | Reads a shared secret |
| `.Generate(.Dotenv { .. })` | Creates a missing key in a dotenv file |
| `.Generate(.ApiCredential { vault: "vault", title: "item" })` | Creates a missing 1Password API Credential |
| `.Generate(.Infisical(.{ .. }))` | Creates a missing shared secret |

Both versions use the same app name and stage to find the deployment. An unavailable store stops the command. Changing where an app keeps state doesn't move its records. Destroy removes the app's resources and leaves the store running.

## Credentials

A credential names a value that the provider reads during deployment. Infra code can pass it to a Worker without reading the value.

```blood
let key = notation.env(id: "api-key", key: "SHOP_API_KEY", track: .Some(.Hmac))
runtime.views.count.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("API_KEY", .Secret(key))],
)
```

With `.Hmac`, set the same `NOTATION_TRACK_KEY` on every machine that plans or deploys. A change to the value changes its revision. For generated values you can use `.Scrypt`. For an environment variable you can supply `version: .Some("v2")` instead and change it yourself. Without tracking or a version, a local source gets a new revision on each deploy.

| Source | What it reads |
|---|---|
| `notation.env(id: .., key: ..)` | An environment variable |
| `notation.dotenv(id: .., path: .., key: ..)` | A key in a dotenv file |
| `notation.one_password(id: .., reference: ..)` | A field such as `op://vault/item/credential` |
| `notation.infisical(id: .., project_id: .., environment: .., key: ..)` | A shared secret, with an optional `path` |

Both engines use the source client from `@notation/cli`. Install the corresponding provider, `@notation/std`, `@notation/1password` or `@notation/infisical`. The reference goes into the graph. The state record holds the revision and a versioned marker. Run with `--live` to read the source. Plan compares revisions. Deploy requests the value only for a write that needs it. Destroy forgets the reference and leaves the source alone.

If several fields come from the same 1Password item, the source client fetches the item once per plan or deploy. It can ask you to unlock the vault. If a batch fails, the CLI lists the affected sources before writing any resources. A source that depends on another resource waits for that resource.

## Account tokens

Cloudflare returns a token's value once. Bind the credential directly to a Worker, put it in Secrets Store, or do both.

```blood
let token = cloudflare.account_token(
    id: "reader",
    policies: [
        .{ effect: .Allow, permission_groups: ["Workers KV Storage Read"], resources: [.Account] },
    ],
)
let store = cloudflare.secrets_store("store")
let copy = store.secret("copy", token.clone())
let _ = cloudflare.worker("api", .File("index.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("TOKEN", .Secret(token)), ("STORED", .StoreSecret(copy))],
)
```

The account token in `CLOUDFLARE_API_TOKEN` needs permission to manage account API tokens. Use the permission group names from Cloudflare in the policy. Both engines resolve those names to IDs when they plan or deploy.

State holds a version for the token. If a Worker loses the binding or a new consumer needs the value later, deploy rolls the token once and updates its consumers. The old value stops working. Plan lists the rotation without requesting a new value. Destroy deletes the app's token and secret and leaves the account's store in place.

## Stateless apps

`notation.App { name: "bootstrap", default_stage: "dev", stateless: true }` corresponds to `state: false`. Run `notation deploy --live`. Both engines ask the stateless providers in the app’s packages to read the destination and decide what to change. There is no deployment database, plan or destroy.

A stateless app can read files, use credential sources, write secrets, and deploy KV namespaces, KV values, Workers and subdomains. Give each Worker a name and owner. The provider checks the ownership tag before changing it.

```blood
let source = notation.env(id: "api", key: "API_KEY")
let _ = notation.dotenv_secret(.Value(source), id: "copy", path: ".env.dev", key: "API_KEY")
let _ = notation.dotenv_secret(.Random(32), id: "token", path: ".env.dev", key: "TOKEN")
```

The first writer keeps the key up to date. The second sets a missing token once, using 32 random bytes encoded as base64url. The file must be untracked and ignored by Git. Use `.Initial(source)` to copy an initial value. `notation.api_credential` and `notation.infisical_secret` also accept initial values.

A Worker can also create its own secret on the first deploy. A deferred writer waits until the Worker needs the value.

```blood
let token = notation.dotenv_secret(.Deferred, id: "access", path: ".env", key: "TOKEN")
let _ = cloudflare.worker("login", .File("index.mjs"),
    identity: .Some(.{ name: "shop-preview", owner: "shop" }),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    previews_enabled: .Some(false),
    bindings: [("TOKEN", .GenerateSecret { destination: token, bytes: 32 })],
)
```

Later versions inherit the secret. Use `.InitialSecret(source)` to copy an existing credential once or `.Secret(source)` to track its revision.

Set `expect: .Some(.Absent)` in the identity to refuse an existing deployment. To check the one you inspected, use `expect: .Some(.Serving { url, version, enabled, verify_only: false })`. The deploy stops if any of those three properties changed. With `verify_only: true` the script must already match. The subdomain can still change.
