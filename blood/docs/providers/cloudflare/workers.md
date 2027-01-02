# Workers

Declare Cloudflare Workers in Blood with `@derive(notation.cloudflare.Worker)` to compile handlers to WebAssembly, wire typed bindings and secrets, expose service RPC methods, and attach custom routes. Notation Deploy uploads each Worker with a generated JavaScript host module and performs create-first replacements.

Deploying Workers requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` (see [Cloudflare Overview](./overview.md)).

## Handle requests with bindings

Pair a shared JSON type, a Worker handler that needs `notation.cloudflare.Env`, and an infrastructure declaration supplying bindings and a compatibility date:

::code-group

```blood [shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct Limits {
    pub max_items: u64
    pub currencies: Vec<str>
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct OrderSummary {
    pub order_id: str
    pub cached: Option<str>
    pub has_receipt: bool
    pub max_items: u64
    pub has_signing_key: bool
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

@derive(notation.cloudflare.Worker)
pub fn orders(id: str) -> orders.OrderSummary
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    let cached = notation.cloudflare.kv_get("CACHE", id)?
    let receipt = notation.cloudflare.r2_get("RECEIPTS", "$id.json")?
    let limits = notation.cloudflare.json<orders.Limits>("LIMITS")?
    let signing_key = notation.cloudflare.store_secret("WEBHOOK_SECRET")
    orders.OrderSummary {
        order_id: id.clone(),
        cached,
        has_receipt: receipt.is_some(),
        max_items: limits.max_items,
        has_signing_key: !signing_key.is_empty(),
    }
}
```

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let cache = notation.cloudflare.kv_namespace(id: "orders-cache", title: "$prefix--orders-cache")
    let receipts = notation.cloudflare.r2_bucket(id: "orders-receipts", name: "$prefix--orders-receipts")
    let stripe_key = notation.env(id: "stripe-key", key: "STRIPE_SECRET_KEY")
    let store = notation.cloudflare.secrets_store("account-store")
    let webhook = store.secret("webhook-signing-secret", notation.env(
        id: "webhook-secret", key: "WEBHOOK_SIGNING_SECRET",
    ))
    let _ = runtime.orders.worker(
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [
            ("CACHE", .Kv(cache)),
            ("RECEIPTS", .R2(receipts)),
            ("STRIPE_KEY", .Secret(stripe_key)),
            ("WEBHOOK_SECRET", .StoreSecret(webhook)),
            ("LIMITS", .Json(notation.value(Limits {
                max_items: 50,
                currencies: ["USD", "EUR"],
            }))),
            ("STAGE_LABEL", .Text(notation.Infra.stage())),
        ],
    )
}
```

::

By default, a Worker derives its ID from its function path, such as `orders-orders`. Pass `id: .Some("orders")` in `WorkerOptions` to set an explicit ID of 1 to 63 lowercase letters, digits, or internal hyphens. Keep that ID stable when renaming the Blood function in an existing deployment.

Handlers can accept scalar parameters from path or query values, headers and cookies via `@notation.cloudflare.Worker(header: "...")`, or the full `notation.Request`. The generated host reads request bodies up to 1 MiB and responds with HTTP 413 for larger payloads.

## Worker URLs

Every Worker receives a `workers.dev` URL by default and exposes three output helpers on its `Endpoint` handle:

- `endpoint.url()` – Public `workers.dev` URL output
- `endpoint.script_name()` – Physical script name output
- `endpoint.version_id()` – Uploaded version ID output used by [Workflows](./workflows.md)

> [!CAUTION]
> **The URL is public**
>
> Anyone with the `workers.dev` URL can invoke the Worker. Authenticate callers before returning private data or mutating state, or pass `url: false` for internal Workers.

Set `previews_enabled: .Some(false)` to disable preview URLs while keeping the main URL. Deploy rejects `previews_enabled` when `url` is `false`. Every Worker automatically includes `nodejs_compat` in `compatibility_flags`.

## Shared bindings

Attach extra bindings after declaration with `add_bindings`, including a Worker's own `url()` output or bindings owned by another infrastructure module:

```blood [infra/callbacks.blood]
orders_api.add_bindings([
    ("SELF_URL", .Output(orders_api.url())),
    ("WEBHOOKS", .Service("webhooks")),
])
```

Binding names must be distinct across both the initial declaration and every `add_bindings` call on the same Worker. Service bindings reference the target Worker's ID and resolve its physical script name automatically, so two Workers can bind each other without forming dependency cycles.

## Routes

Routes map a URL pattern in one of your Cloudflare zones to a Worker. Before deploying a route, confirm that the deploy token has **Workers Routes: Edit** on the zone and that the hostname has a proxied [DNS record](./dns.md).

```blood [infra/routes.blood]
let zone_id = "023e105f4ecef8ad9ca31a8372d0c353"

let _ = orders_api.route(
    id: "route:orders",
    zone_id: zone_id.clone(),
    pattern: "shop.example.com/orders/*",
)

let _ = notation.cloudflare.workers_route(
    id: "route:orders-assets",
    zone_id: zone_id.clone(),
    pattern: "shop.example.com/orders/assets/*",
)
```

The second call omits `script` to bypass the broader Worker route for static assets. Pass `script: .Some("existing-worker")` to `notation.cloudflare.workers_route` to send matching requests to a script outside this deployment.

Patterns accept an optional `http://` or `https://` scheme, a lowercase host, a path, and no port or query string. Wildcards may appear only at the start of the host or the end of the path. End a pattern with `*` to match requests carrying query strings.

> [!CAUTION]
> **Deleting a Worker deletes its routes**
>
> Cloudflare removes every route pointing at a deleted Worker, including routes created outside Deploy. Move external routes before removing a Worker, changing its ID, or forcing replacement.

Deploy rejects duplicate patterns already owned by another route ID in the same zone. When moving a pattern from one declared route to another, remove it from the first route in one deploy and assign it to the second route in the next deploy.

## Service RPC

Derive `notation.cloudflare.Rpc` on a Blood function to expose typed JSON RPC methods from a Worker. Use `.Entrypoint` with `notation.cloudflare.worker` when the Worker exposes methods without an HTTP fetch handler, or pass `methods` to a regular `.worker` call:

::code-group

```blood [runtime/pricing.blood]
namespace orders.runtime

@derive(notation.cloudflare.Rpc)
pub fn total_cents(unit_cents: u64, quantity: u64) -> u64 {
    unit_cents * quantity
}
```

```blood [runtime/checkout.blood]
namespace orders.runtime

@derive(notation.cloudflare.Worker)
pub fn quote(unit_cents: u64, quantity: u64) -> u64
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    total_cents.call(unit_cents, quantity).send("PRICING")?
}
```

```blood [infra/pricing.blood]
namespace orders

pub fn pricing_infra() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.worker("pricing", .Entrypoint, .{
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        url: false,
        methods: [runtime.total_cents.rpc()],
    })
    let _ = runtime.quote.worker(
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("PRICING", .Service("pricing"))],
    )
}
```

::

`total_cents.call(unit_cents, quantity)` checks argument and return types at compile time. Call `total_cents.rpc_with(name: .Some("calculateTotal"))` on the server and `.named("calculateTotal")` on the call handle to keep a public RPC name stable when renaming a Blood function.

To invoke an RPC method implemented in JavaScript, call `notation.cloudflare.rpc<T>` directly:

```blood [runtime/checkout.blood]
let total = notation.cloudflare.rpc<u64>(
    "PRICING",
    "calculateTotal",
    [notation.value(1500u64), notation.value(3u64)],
)?
```

Arguments and return values travel as JSON. Reserved runtime names such as `fetch`, `tail`, `queue`, and `alarm` cannot be used as RPC method names. Remote failures or decoding mismatches return `notation.cloudflare.BadBinding`.

## Logs and tail events

Worker logs and uncaught exceptions can be routed through three options on `WorkerOptions`:

| Option | Destination |
| :--- | :--- |
| `observability` | Workers Logs in the Cloudflare dashboard |
| `logpush` | Account Logpush jobs for the `workers_trace_events` dataset |
| `tail_consumers` | Tail handlers on other declared Workers |

Every deploy writes all three settings from config and disables options omitted from config. Setting `observability: .{ enabled: true, head_sampling_rate: .Some(0.1) }` logs 10% of requests; omitting `head_sampling_rate` while enabled logs every request. Deploy rejects `head_sampling_rate` outside `0` to `1` or when `enabled` is `false`.

To consume tail events in Blood, derive `notation.cloudflare.Tail` on a function taking `Vec<notation.cloudflare.TailEvent>` and register it in `methods`:

::code-group

```blood [runtime/audit.blood]
namespace orders.runtime

@derive(notation.cloudflare.Tail)
pub fn audit(events: Vec<notation.cloudflare.TailEvent>) needs { notation.cloudflare.Env } {
    for event in events {
        notation.cloudflare.kv_put("LOGS", "last-outcome", event.outcome)
    }
}
```

```blood [infra/logging.blood]
namespace orders

pub fn logging_infra(logs_kv: notation.cloudflare.Namespace) needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.worker("log-sink", .Entrypoint, .{
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        url: false,
        bindings: [("LOGS", .Kv(logs_kv))],
        methods: [runtime.audit.tail()],
    })
    let _ = runtime.orders.worker(
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        observability: .{ enabled: true, head_sampling_rate: .Some(0.1) },
        logpush: true,
        tail_consumers: ["log-sink"],
    )
}
```

::

A Worker cannot list itself in `tail_consumers`. To stream live logs locally, look up the physical script name with `notation dashboard --live` and pass it to Wrangler:

```sh [Terminal]
npx wrangler tail <script-name> --format pretty
```

## Worker loaders

Bind `.WorkerLoader` to execute dynamically supplied JavaScript Workers inside an isolated sandbox:

```blood [runtime/preview.blood]
namespace orders.runtime

@derive(notation.cloudflare.Worker)
pub fn preview() -> notation.Response
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    let modules: Map<str, str> = Map.new()
    modules.insert("main.js", r#"export default {
        fetch() { return new Response("Preview ready") }
    }"#)
    let sandbox = notation.cloudflare.DynamicWorker {
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        main_module: "main.js",
        modules,
        cpu_ms: .Some(50),
        sub_requests: .Some(5),
    }
    sandbox.fetch("LOADER", "https://preview.local/")?
}
```

Loaded Workers receive only the values in their `env` map. Outbound network access defaults to `.None`; pass `.Service("PROXY")` to route through a binding on the parent Worker, or `.Internet` to allow parent outbound access. Set `cache_id` to reuse an isolate and change that ID whenever the code or environment changes.

## External Workers

Use `notation.cloudflare.worker` with `.File` for a prebuilt ES module, or with `.Bundle` for a TypeScript/JavaScript [bundle](../../authoring/bundles.md) compiled with `platform: .Workerd`:

```blood [infra/external.blood]
let webhook_bundle = notation.bundle(
    id: "webhook-ingest",
    platform: .Workerd,
    entry: "external/webhook-ingest.ts",
)

let _ = notation.cloudflare.worker("webhook-ingest", .Bundle(webhook_bundle), .{
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    url: false,
    bindings: [("SOURCE", .Text("stripe"))],
})

let _ = notation.cloudflare.worker("legacy-router", .File("external/router.mjs"), .{
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
})
```

`.Bundle` rejects `.Node` bundles, and `.File` or `.Bundle` Workers cannot declare Blood `methods` because they export handlers and classes directly from JavaScript.

## Stateless Workers

Set `stateless: true` on the app and supply `identity: .Some(notation.Identity { name: "orders-api", owner: "orders" })` on `WorkerOptions`. Use distinct names for distinct stages. The Blood engine checks ownership and compares the modules, settings, bindings and secret revisions with the newest upload serving all traffic.

Finish or cancel a split rollout before deploying. If an upload stopped partway through, check which version serves traffic and retry with the same [secret destinations](./secrets.md#initialize-a-stateless-worker). The CLI waits at least 20 seconds before treating an existing Worker as empty. If the serving version already matches, it can finish the `workers.dev` route without publishing again.

## If a deployment or version read fails

Blood checks the serving version when it compares a Worker with your code. A missing deployment or version after a successful Worker lookup does not mean the Worker is gone. Check which version serves traffic in Cloudflare and retry after a recent upload has propagated. Blood reports a persistent read failure without recreating the Worker.

## Reference

### `WorkerOptions`

Passed to `<fn>.worker(options)` and `notation.cloudflare.worker(id, code, options)`:

| Option | Description |
| :--- | :--- |
| `id` | Explicit Worker ID replacing the derived function name |
| `compatibility_date` | Required `std.time.Date` pinning `workerd` runtime behavior |
| `compatibility_flags` | Extra Cloudflare compatibility flags |
| `url` | Enables the public `workers.dev` URL and `endpoint.url()` |
| `previews_enabled` | Optional toggle for `workers.dev` preview URLs |
| `observability` | `Observability` settings for Workers Logs |
| `logpush` | Enables Logpush for `workers_trace_events` |
| `bindings` | List of `(str, Binding)` pairs exposed on `notation.cloudflare.Env` |
| `methods` | List of RPC, queue or tail `Method` handlers |
| `tail_consumers` | List of Worker IDs receiving this Worker's tail events |
| `identity` | Optional `notation.Identity` for stateless deployments |

`url` defaults to `true`, `logpush` defaults to `false`, and `compatibility_flags` always includes `"nodejs_compat"`. Do not set `id` in `WorkerOptions` when calling `notation.cloudflare.worker`, which takes the ID as its first argument. `WorkerCode` accepts `.File(path)`, `.Bundle(bundle)`, or `.Entrypoint`.

### `Observability`

| Field | Description |
| :--- | :--- |
| `enabled` | Turns Workers Logs on or off |
| `head_sampling_rate` | Fraction of requests logged, from `0.0` to `1.0` |

`enabled` defaults to `false`. When `enabled` is `true` and `head_sampling_rate` is `.None`, Deploy sets `head_sampling_rate` to `1.0`.

### `RouteOptions`

Passed to `endpoint.route(options)` and `notation.cloudflare.workers_route(options)`:

| Option | Description |
| :--- | :--- |
| `id` | Unique route resource ID within the deployment |
| `zone_id` | Cloudflare zone ID owning the hostname |
| `pattern` | Lowercase host and path pattern with no port or query |
| `script` | Optional external Worker script name |

Omit `script` when calling `endpoint.route`, which binds the route to the Worker's `script_name()` output. In `notation.cloudflare.workers_route`, omitting `script` creates a bypass route.

### `Binding` variants

| Variant | Description |
| :--- | :--- |
| `.Text(str)` | Plain-text string binding |
| `.Output(notation.Output)` | Plain-text binding resolved from a resource output |
| `.Joined(notation.Joined)` | Plain-text binding joining strings and outputs |
| `.Derived(notation.Derived)` | Plain-text binding computed from outputs |
| `.Json(std.json.Value)` | JSON binding encoded via `notation.value` |
| `.Secret(notation.Credential)` | Encrypted `secret_text` binding |
| `.InitialSecret(notation.Credential)` | Stateless initial secret set on first ownership |
| `.GenerateSecret { destination, bytes }` | Stateless generated random secret |
| `.Service(str)` | Service binding targeting another Worker ID |
| `.Workflow(Workflow)` | [Workflow](./workflows.md#declare-and-bind-a-workflow) on this Worker or another Worker |
| `.DurableObject(DurableObject)` | Durable Object namespace binding |
| `.Kv(Namespace)` | Workers KV namespace binding |
| `.Queue(Queue)` | [Queue](./queues.md) producer bound by the `QueueName` output |
| `.D1(D1Database)` | [D1 database](./d1.md) bound by its `DatabaseId` output |
| `.Vectorize(VectorIndex)` | [Vectorize index](./vectorize.md) |
| `.Artifacts(ArtifactsNamespace)` | [Artifacts namespace](./artifacts.md) for Git repositories |
| `.R2(Bucket)` | R2 bucket binding forwarding non-default jurisdiction |
| `.StoreSecret(StoredSecret)` | Secrets Store secret binding |
| `.WorkerLoader` | Dynamic Worker Loader binding |
| `.VersionMetadata` | Script version metadata binding |

Plain-text, JSON, output, joined, and derived bindings are stored in state and printed in plans; never pass credentials through them.

### `notation.cloudflare.Env` runtime functions

| Function | Description |
| :--- | :--- |
| `notation.cloudflare.text(name)` | Reads a plain-text or secret string binding |
| `notation.cloudflare.json<T>(name)` | Decodes a JSON binding as `T` |
| `notation.cloudflare.version_metadata(name)` | Reads `id`, `tag`, and `timestamp` metadata |
| `notation.cloudflare.store_secret(name)` | Reads a Secrets Store secret value |
| `notation.cloudflare.queue_send(name, body, delay_seconds)` | Sends one JSON message to a [queue](./queues.md) |
| `notation.cloudflare.d1_query<T>(name, query, args, allow_replicas)` | Runs a prepared [D1 statement](./d1.md#query-d1-from-a-worker) and returns `Vec<T>` |
| `notation.cloudflare.kv_get(name, key, cache_ttl)` | Reads a KV key as `Option<str>` |
| `notation.cloudflare.kv_put(name, key, value)` | Writes a string value to KV |
| `notation.cloudflare.kv_delete(name, key)` | Removes a key from KV |
| `notation.cloudflare.fetch(name, url, request)` | Calls a service binding and returns `notation.Response` |
| `notation.cloudflare.object_fetch(name, object_name, url, request)` | Calls a named Durable Object instance |
| `notation.cloudflare.rpc<T>(binding, method, args)` | Invokes an untyped service RPC method |
| `notation.cloudflare.object_rpc<T>(binding, name, method, args)` | Invokes an untyped Durable Object RPC method |
| `notation.cloudflare.r2_list(name, options)` | Lists R2 objects returning `R2Page` |
| `notation.cloudflare.r2_head(name, key)` | Reads R2 object metadata as `Option<R2Object>` |
| `notation.cloudflare.r2_get(name, key)` | Downloads an R2 object as `Option<Vec<u8>>` |
| `notation.cloudflare.r2_put(name, key, bytes, options)` | Uploads bytes to R2 returning `R2Object` |
| `notation.cloudflare.r2_delete(name, key)` | Deletes an R2 object |

### `DynamicWorker` options

| Field | Description |
| :--- | :--- |
| `compatibility_date` | Required `std.time.Date` for the loaded isolate |
| `main_module` | Entry module key present in `modules` |
| `modules` | `Map<str, str>` mapping module names to source code |
| `compatibility_flags` | Extra compatibility flags |
| `env` | `Map<str, std.json.Value>` passed to the loaded Worker |
| `cache_id` | Optional key reusing an isolate across calls |
| `entrypoint` | Optional named entrypoint inside the loaded module |
| `outbound` | `.None`, `.Internet`, or `.Service(binding)` |
| `cpu_ms` | Optional CPU time cap in milliseconds |
| `sub_requests` | Optional subrequest cap |

### Deployment lifecycle

- **Create-first replacements** – Changing `id` or replacing a Worker uploads the new script before deleting the old one.
- **Account guard** – Changing `CLOUDFLARE_ACCOUNT_ID` for an existing Worker aborts to protect hosted state.
- **Existing scripts** – Creating a Worker fails if an unmanaged script in Cloudflare already uses the generated `ScriptName`.
- **Dependent deletions** – Managed referencing Workers delete with their target; unmanaged script, Pages project, or tail producer references abort deletion.
- **Gradual rollouts** – Updates abort if two or more versions split non-zero traffic; finish or cancel the rollout in Cloudflare before deploying.
- **Secret inheritance** – When updating code or bindings, unchanged secrets inherit from the previously serving version without re-uploading their values. Updates also keep a secret that was never in your code, such as one from the Cloudflare dashboard or `wrangler secret put`. A secret must be in the version that serves the traffic. Deploy drops one that you only saved in a version that isn't deployed. A secret that you remove from your code is deleted.
