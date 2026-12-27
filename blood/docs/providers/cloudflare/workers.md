# Workers

A Blood Worker can receive HTTP requests, handle RPC calls and collect traces from other Workers. The compiler builds the Blood code to WebAssembly. A JavaScript module connects the exported handlers to Cloudflare and waits for asynchronous binding calls.

## Handle a request

This Worker reads its title from a binding. The declaration sets the binding, the compatibility date and the Worker ID.

::code-group

```blood [runtime/home.blood]
namespace shop.runtime

@derive(cloudflare.Worker)
pub fn home() -> notation.Response needs { cloudflare.Env } {
    notation.Response.text(cloudflare.text("TITLE"))
}
```

```blood [infra/shop.blood]
let home = runtime.home.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("TITLE", .Text("Shop"))],
)
```

::

`home` gets its ID from the function name. Set `id: .Some("storefront")` to choose another. Use 1 to 63 lowercase letters, digits and hyphens. Start and end with a letter or digit. Keep the ID when renaming a function in an existing deployment.

A handler can also take [typed inputs](../../core/types.md) from the body, query string, cookies and headers, or the full `notation.Request`. The generated handler reads up to 1 MiB and answers 413 for larger bodies.

## Worker URLs

A Worker gets a workers.dev URL by default. `home.url()` is an output for that URL. The other outputs are `home.script_name()` for the physical name and `home.version_id()` for the uploaded version. A [workflow](./workflows.md) can follow this version.

Pass `url: false` for an internal Worker. Set `previews_enabled: .Some(false)` to disable preview URLs while keeping the main URL. Notation adds `nodejs_compat` to any `compatibility_flags` you supply.

## Routes

To serve a Worker at your own hostname, create a proxied [DNS record](./dns.md) and give the deploy token **Workers Routes Edit** on the zone. Then attach a route.

```blood [infra/shop.blood]
let _ = home.route(
    id: "route:shop", zone_id: zone.clone(), pattern: "shop.example.com/*",
)
let _ = cloudflare.workers_route(
    id: "route:assets", zone_id: zone.clone(), pattern: "shop.example.com/assets/*",
)
```

The second route omits `script`. Requests for assets bypass the more general route. Use `script: .Some("another-worker")` to send requests to an existing script outside this deployment.

Give each pattern a lowercase host and a path. A wildcard can start the host or end the path. Leave out queries and ports. The route's output is its Cloudflare ID.

**Deleting a Worker also deletes its routes**, including routes added outside Notation. Move those routes before removing the Worker, changing its ID or requesting a replacement.

## Bindings

Each binding has a name and a value. Use `bindings` at declaration time or pass the endpoint to another module and call `home.add_bindings([("ORIGIN", .Output(home.url()))])` there.

| Binding | Use from a handler that needs `cloudflare.Env` |
| --- | --- |
| `.Text("Shop")`, `.Output(ref)`, `.Joined(parts)` or [`.Derived(label)`](../../core/outputs-and-contributions.md#transform-an-output) | `cloudflare.text("TITLE")` |
| `.Json(notation.value(42u64))` | `cloudflare.json<u64>("LIMIT")?` |
| [`.Secret(key)`](./secrets.md) | `cloudflare.text("API_KEY")` |
| `.StoreSecret(secret)` | `cloudflare.store_secret("WEBHOOK")` |
| [`.Kv(settings)`](./kv.md) | `cloudflare.kv_get("SETTINGS", "currency")?` |
| [`.R2(photos)`](./r2.md) | `cloudflare.r2_get("PHOTOS", "tea.jpg")?` |
| `.Service("service")` | `cloudflare.fetch("API", url, request)?` |
| [`.DurableObject(carts)`](./durable-objects.md) | `cloudflare.object_fetch("CARTS", user, url, request)?` |
| `.VersionMetadata` | `cloudflare.version_metadata("VERSION")?` |

Use distinct names across the declaration and contributions. A service binding refers to the other Worker's ID. Its fetch call sends the method, headers and body and returns a `notation.Response`.

## Service RPC

Expose `add` on a private Worker. Use `.Entrypoint` for a Worker that only exports methods. A Worker with a fetch handler accepts the same `methods` option on `.worker`.

::code-group

```blood [runtime/operations.blood]
@derive(cloudflare.Rpc)
pub fn add(a: u64, b: u64) -> u64 {
    a + b
}
```

```blood [infra/operations.blood]
let _ = cloudflare.worker("service", .Entrypoint,
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    url: false,
    methods: [add.rpc()],
)
```

::

Bind `("OPS", .Service("service"))` on the caller. The call `add.call(20, 22).send("OPS")?` checks both arguments against `add` and returns a `u64`. A JavaScript Worker calls `await env.OPS.add(20, 22)`.

For a method defined in JavaScript, supply the name and result type explicitly.

```blood [runtime/checkout.blood]
let sum = cloudflare.rpc<u64>("OPS", "add", [notation.value(20u64), notation.value(22u64)])?
```

Arguments and results travel as JSON. A failed method or an unexpected result type gives the caller `cloudflare.BadBinding`. To keep the public name when renaming the Blood function, use `total.rpc_with(name: .Some("add"))` and `total.call(20, 22).named("add").send("OPS")?`.

## Logs and tail events

Use `observability: .{ enabled: true, head_sampling_rate: .Some(0.1) }` to sample a tenth of requests. With observability enabled, omitting the rate logs every request. `logpush: true` enables Logpush for the script.

To receive events in Blood, add `tail_consumers: ["logger"]` to the observed Worker. Declare `logger` with `methods: [audit.tail()]` and bind a KV namespace as `LOGS`.

```blood [runtime/logs.blood]
@derive(cloudflare.Tail)
pub fn audit(events: Vec<cloudflare.TailEvent>) needs { cloudflare.Env } {
    for event in events {
        cloudflare.kv_put("LOGS", "last-outcome", event.outcome)
    }
}
```

A tail consumer cannot observe itself. Treat request details and log messages as private data.

## Worker loaders

Add `("LOADER", .WorkerLoader)` to the host. Its handler can run another Worker from source.

```blood [runtime/preview.blood]
@derive(cloudflare.Worker)
pub fn preview() -> notation.Response
    needs { cloudflare.Env } fails { cloudflare.BadBinding } {
    let modules: Map<str, str> = Map.new()
    modules.insert("main.js", r#"export default {
        fetch() { return new Response("Preview") }
    }"#)
    let page = cloudflare.DynamicWorker {
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        main_module: "main.js", modules,
    }
    page.fetch("LOADER", "https://preview.local/")?
}
```

A loaded Worker gets the values in its own `env` map. Outbound requests are disabled by default. Use `outbound: .Service("PROXY")` to route them through a binding on the host. `.Internet` gives it the parent's outbound access.

Set `cpu_ms` and `sub_requests` to bound the work. Supply `cache_id` to reuse an isolate and change the ID when the code or environment changes. See the [Worker Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/).

## External Workers

For an ES module, use `cloudflare.worker("home", .File("home.mjs"), options)`. For TypeScript, declare a [bundle](../../authoring/bundles.md) with `platform: .Workerd` and pass `.Bundle(bundle)`. Export handlers and classes from that module. Use this form when a handler needs streaming bodies or passes RPC references.

## Stateless Workers

For a [stateless deployment](../../core/project-config.md), set `identity: .Some(.{ name: "shop-preview", owner: "shop" })`. The provider checks the ownership tag before updating the script. You can supply an initial secret during installation as described under [Secrets](./secrets.md).
