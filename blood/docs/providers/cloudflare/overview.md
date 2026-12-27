# Cloudflare Overview

`cloudflare` in `@notation/blood` deploys Cloudflare Workers, Workers routes, Durable Objects, Containers, Workflows, Queues, KV, R2, Vectorize, Artifacts, DNS, Access, Secrets Store, and Account Tokens with Notation Deploy. Blood runtime handlers compile to WebAssembly while infrastructure declarations wire bindings, permissions, and outputs automatically.

## Before you start

The quickstart below deploys a Worker, a KV namespace, and an R2 bucket from a new project directory.

| Prerequisite | Requirement |
| :--- | :--- |
| Blood | Version 0.0.23 with a C compiler on your `PATH` |
| Node.js | Version 22.13 or newer |
| Git | Used during state setup to confirm `.env` is ignored |
| Subdomain | A `workers.dev` subdomain under **Workers & Pages** in the Cloudflare dashboard |
| R2 subscription | Enabled under **Storage & databases > R2 > Overview** when deploying R2 buckets |
| API token | Configured with the permissions in [Credentials](#credentials) |

Deploy does not create your account's `workers.dev` subdomain. Complete that setup in the Cloudflare dashboard before deploying a Worker with a public URL or a managed state store.

## Credentials

Every live Cloudflare `plan`, `deploy`, and `destroy` command reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. [Create an API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) for your account with only the permissions your resources require:

| Permission | Needed for |
| :--- | :--- |
| Workers Scripts: Edit | Managed state store, Workers, Durable Objects, Workflows, and `workers.dev` URLs |
| Workers KV Storage: Edit | KV namespaces and values |
| Workers R2 Storage: Edit | R2 buckets |
| Tag: Write | R2 bucket tags |
| Workers R2 Data Catalog: Write | Basin Catalog |
| Queues: Edit | Queues |
| Workers Routes: Edit | Worker routes on a zone |
| Access Policies: Write | Access policies |
| DNS: Edit | DNS records on a zone |
| Containers: Edit | Container images, applications, and registries |

The quickstart needs Workers Scripts, Workers KV Storage, and Workers R2 Storage edit permissions. Worker routes and DNS records require zone-scoped permissions on the target zone.

Export both credentials in your shell before running CLI commands:

```sh [Terminal]
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
export CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
```

### Account binding

Account resources record `AccountId` in deployment state and reuse that account for updates and deletes. Zone resources such as `WorkersRoute` and `DNSRecord` record `ZoneId`. Changing `CLOUDFLARE_ACCOUNT_ID` cannot move an existing account resource to another account; destroy the original stage first or target a new stage instead.

## Quickstart

Scaffold a new Blood project and initialize Git so the CLI can verify that `app/.env` stays ignored:

```sh [Terminal]
@pm.dlx("create-notation@latest orders-app --blood")
cd orders-app
git init
```

Choose an unused managed state store name in `app/main.blood`, then replace the scaffolded files with an R2 bucket, a KV namespace, and a Worker that reads both from `cloudflare.Env`:

::code-group

```blood [app/shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct Limits {
    pub max_items: u64
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct OrderStatus {
    pub order_id: str
    pub cached: Option<str>
    pub has_receipt: bool
    pub max_items: u64
}
```

```blood [app/runtime/orders.blood]
namespace orders.runtime

@derive(cloudflare.Worker)
pub fn status(id: str) -> orders.OrderStatus
    needs { cloudflare.Env } fails { cloudflare.BadBinding } {
    let cached = cloudflare.kv_get("CACHE", id)?
    let receipt = cloudflare.r2_get("RECEIPTS", "$id.json")?
    let limits = cloudflare.json<orders.Limits>("CONFIG")?
    orders.OrderStatus {
        order_id: id,
        cached,
        has_receipt: receipt.is_some(),
        max_items: limits.max_items,
    }
}
```

```blood [app/infra/orders.blood]
namespace orders

pub fn infra() needs { cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let cache = cloudflare.kv_namespace(
        id: "orders-cache",
        title: "$prefix--orders-cache",
    )
    let receipts = cloudflare.r2_bucket(
        id: "orders-receipts",
        name: "$prefix--orders-receipts",
    )
    let _ = runtime.status.worker(
        id: .Some("status"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [
            ("CACHE", .Kv(cache)),
            ("RECEIPTS", .R2(receipts)),
            ("CONFIG", .Json(notation.value(Limits { max_items: 50 }))),
        ],
    )
}
```

```blood [app/main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { cloudflare.NoAccount } {
    let store = notation.SharedState {
        name: "orders-state",
        token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
    }
    let app = notation.App {
        name: "orders-app",
        default_stage: "dev",
        state: .Some(store),
        typescript_cli: "../node_modules/.bin/notation",
    }
    provide { cloudflare.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

```blood [app/package.blood]
Package {
    name: "orders"
    entry: "orders.main"
    deps: [Dep { name: "notation" }]
}
```

```blood [workspace.blood]
Workspace {
    members: ["app", "app/.notation/*", ".notation/sdk/packages/notation"]
}
```

::

Include `notation.Infra.app()` and `notation.Infra.stage()` in explicit KV titles and R2 bucket names so multiple stages can share a Cloudflare account without colliding.

### Preview and deploy

Compile locally and create the [managed state store](../../cli/state-deploy.md) before deploying the `dev` stage:

```sh [Terminal]
@pm.run("notation", "compile")
@pm.run("notation", "state deploy --live")
@pm.run("notation", "plan --live")
@pm.run("notation", "deploy --live")
```

Confirm the state store setup when prompted. Deploy saves the generated state token in `app/.env` and pins the store URL in `app/main.blood`. Commit `app/main.blood`, keep `app/.env` private, and back up the token securely.

### Call the Worker

Open the local dashboard to inspect the generated script name:

```sh [Terminal]
@pm.run("notation", "dashboard --live")
```

Select `worker:status` at `http://localhost:6682` and copy its **Script name**. Press `Ctrl+C` when finished, then send a request with your `workers.dev` subdomain:

```sh [Terminal]
curl "https://<script-name>.<your-subdomain>.workers.dev/?id=1042"
```

Because both stores start empty, the Worker responds with `{"orderId":"1042","cached":null,"hasReceipt":false,"maxItems":50}`.

### Local previews without live calls

Run `plan` without `--live` to inspect declarations without contacting Cloudflare:

```sh [Terminal]
@pm.run("notation", "plan")
```

`cloudflare.Provider.Program` still requires `CLOUDFLARE_ACCOUNT_ID` to be set in your shell for local plans, even though no API call leaves your machine.

### Delete the stage

The deployed Worker has a public URL until you remove the stage:

```sh [Terminal]
@pm.run("notation", "destroy --live --stage dev")
```

`destroy` deletes the Worker, the KV namespace, and the R2 bucket. It leaves the shared `orders-state` Worker running because other stages can use it; delete that Worker in Cloudflare once no stage needs its data.

## Reference

### Provider layer and bundle

`cloudflare` exposes one provider layer and one combined effect bundle for infrastructure functions:

| Symbol | Description |
| :--- | :--- |
| `cloudflare.Provider` | Service returning the active account ID from `account_id()` |
| `cloudflare.Provider.Program` | Layer reading `CLOUDFLARE_ACCOUNT_ID` from `std.sys.Env` |
| `cloudflare.Infra` | Effect bundle combining `notation.Infra` and `cloudflare.Provider` |
| `cloudflare.NoAccount` | Error returned when `CLOUDFLARE_ACCOUNT_ID` is unset |

Provide both `cloudflare.Provider.Program` and `notation.Infra.Program(app)` inside `main()`. Infrastructure functions that declare Cloudflare resources write `needs { cloudflare.Infra }`.

### Managed state and stateless deployments

Set `state: .Some(store)` on `notation.App` to store deployment state in a managed Cloudflare Worker, or leave `state: .None` for local SQLite at `.notation/workflows.db` (see [State](../../core/state.md)).

For bootstrap projects that cannot depend on a state store, set `stateless: true` on `notation.App` and supply `identity` on stateless resources (see [Project Config](../../core/project-config.md)). Stateless deployments take no lock and leave removed resources running in Cloudflare until you delete them directly.

### Supported resource types

High-level declarations in `cloudflare` emit these resource types:

| Service | Resource types |
| :--- | :--- |
| Workers | `WorkerScript`, `WorkerSubdomain` |
| Workers routing | `WorkersRoute` |
| Workflows | `Workflow`, `WorkflowsScriptTriggers` |
| Queues | `Queue` |
| KV | `KVNamespace`, `KVValue`, `KVJsonValue` |
| R2 | `R2Bucket`, `R2PublicAccess`, `R2LifecycleRule`, `R2CorsPolicy`, `R2BucketLockConfiguration`, `R2LocalUploads`, `R2BucketTags`, `R2EventNotification`, `R2Catalog`, `R2CustomDomain` |
| Vectorize | `VectorizeIndex`, `VectorizeMetadataIndex` |
| Artifacts | `ArtifactsNamespace`, `ArtifactsRepository` |
| DNS | `DNSRecord` |
| Access | `AccessPolicy` |
| Containers | `ContainerApplication`, `ContainerImage`, `ContainerRegistry` |
| Secrets Store | `SecretsStore`, `SecretsStoreSecret` |
| Tokens | `AccountToken` |

### Physical naming

Cloudflare services enforce different character sets, separators, and length limits (see [Physical Names](../../core/physical-names.md)):

- **Generated names** – Workers accept an ID of 1 to 63 lowercase letters, digits, or internal hyphens, with physical `ScriptName` capped at 54 characters; replacements create the new Worker before deleting the old one.
- **Validated identifiers** – Durable Object namespaces use stable IDs that preserve stored state across class renames and host transfers; container image repositories use up to 255 lowercase `[a-z0-9]` characters separated by `.`, `_`, `__`, `-`, or `/`.
- **Explicit names** – `R2Bucket` requires 3 to 63 lowercase letters, digits, or internal hyphens; `KVNamespace` titles accept 1 to 512 characters and update in place; `Workflow` names accept 1 to 64 letters, digits, underscores, or hyphens with no leading hyphen and trigger replacement when changed.
