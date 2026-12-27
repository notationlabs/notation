# Functions

A function that runs in the cloud has a derive, which says where it runs:

| Derive | Runs on |
|---|---|
| `@derive(aws.Lambda)` | :lambda: AWS Lambda |
| `@derive(cloudflare.Worker)` | :workers: Cloudflare Workers, on a workers.dev URL |

This one runs on Lambda:

```blood
namespace shop.runtime

@derive(aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } {
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

The derive adds `checkout.lambda`. Infra code calls it to add the function to the infrastructure:

```blood
runtime.checkout.lambda()
```

On a Worker, the derive adds `.worker` instead. The function's ID is its name, `checkout`. See [Layout](/docs/layout) for functions in a nested namespace.

## Parameters and results

`order` is the body of a request, or a message from a queue. The body and the result are JSON, so their types derive `std.Json`:

```blood
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}
```

A function can also take values from the path, query string, headers and cookies, or read the whole request. See [APIs](/docs/apis).

A function can fail. See [Errors](/docs/errors).

## Services

The queues and stores that a function uses aren't parameters. They go in `needs`:

```blood
needs { shop.Orders, shop.Customers }
```

See [Queues](/docs/queues) and [Stores](/docs/stores) for how to write a service.

A Lambda function can use queues, and a Worker can use KV stores. `notation plan` stops if a function needs a service that it can't use, or that infra code doesn't declare:

```text
shop.runtime.checkout needs shop.Orders, but the infra code doesn't declare it
```

## :lambda: Lambda options

To set options, use `lambda_with`:

```blood
runtime.ship.lambda_with(timeout: .Some(30), memory: .Some(256))
```

| Option | Unit | Lambda's default |
|---|---|---|
| `timeout` | Seconds | 3 |
| `memory` | Megabytes | 128 |
| `concurrency` | Copies of the function that can run at the same time | No limit of its own |

## Lambda environment and permissions

A handler can read the variables you declare for it.

```blood
@derive(aws.Lambda)
pub fn greeting() -> str needs { aws.Env } fails { aws.MissingVariable } {
    let title = aws.Env.get("TITLE")?
    "Welcome to $title"
}
```

Give the handler a value when you declare it. You can add more entries to an existing handle.

```blood
let page = runtime.greeting.lambda_with(env: [("TITLE", .Text("Shop"))])
page.add_env([("ORDER_URL", .Output(orders.url()))])
page.add_policy([orders.grant([.SendMessage])])
```

Here `orders` is a queue. Use a queue service in `needs` to have Notation supply the URL and grant together. Use `.Secret(key)` for a [credential](/docs/config). The simulator can read a text binding. It stops if a function tries to read a credential or an output that needs a deployment.

## External Lambda code

Pass `aws.lambda` a file or a ZIP from another build. The path starts in the app's folder.

```blood
let lookup = aws.lambda(
    id: "lookup",
    code: .File("external/prices.py"),
    runtime: "python3.12",
    handler: "lookup",
)
api.get("/prices/{item}", lookup)
```

Deploy archives `prices.py` as `prices.py.zip` and sets the handler to `prices.lookup`. With `.Zip("external/prices.zip")`, it reads the archive as it is. The defaults are `nodejs22.x` and `handler`. The function receives Lambda's original event. Use `aws.lambda_for<Order>(..)` to give a queue or an event the type of the message the function expects.

A bundle can include imported modules.

```blood
let code = notation.bundle(id: "prices", platform: .Node, entry: "external/prices.ts")
let lookup = aws.lambda(id: "lookup", code: .Bundle(code))
```

The file packager and bundler use the [TypeScript CLI](/docs/config) so the same source produces the same archive in either version. You can pass `modules` to `notation.bundle`, a map of generated module names to their source. A bundle can start at any of those names.

## :workers: Worker options

A Worker takes its parameters from the query string, headers, cookies and body. The Blood handler reads up to 1 MiB per request and returns 413 for a larger body.

A Worker always has options, because `compatibility_date` is required. Cloudflare runs the Worker as its runtime behaved on that date. Workers can share the same options:

```blood
let options = cloudflare.WorkerOptions {
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
}
runtime.views.record.worker(options)
runtime.views.count.worker(options)
```

Set `url: false` to leave out the workers.dev URL. Use `compatibility_flags` to add flags. The CLI includes `nodejs_compat` as in TypeScript.

To log a sample of requests, set `observability` in the options:

```blood
observability: .{ enabled: true, head_sampling_rate: .Some(0.1) },
```

With logging enabled, the default rate is 1, for all requests. Set `logpush: true` to send events to Logpush.

## Worker modules and bindings

Use `cloudflare.worker` for a JavaScript module. For TypeScript, give it a bundle with `platform: .Workerd`. A binding makes a value available on `env` under the given name.

```blood
let settings = cloudflare.kv_namespace(id: "settings", title: "shop-settings")
let photos = cloudflare.r2_bucket(id: "photos", name: "shop-photos")
let code = notation.bundle(id: "backend", entry: "service.ts", platform: .Workerd)
let service = cloudflare.worker("service", .Bundle(code),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    url: false,
    bindings: [("SETTINGS", .Kv(settings)), ("PHOTOS", .R2(photos))],
)
let home = cloudflare.worker("home", .File("home.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [
        ("TITLE", .Text("Shop")),
        ("SERVICE", .Service("service")),
        ("FLAGS", .Json(notation.value<Vec<str>>(["preview"]))),
    ],
)
home.add_bindings([("ORIGIN", .Output(home.url()))])
```

The service can be private. Its caller uses `env.SERVICE.fetch(request)`. The home page can read its own workers.dev URL as `env.ORIGIN`. `home.script_name()` gives the generated name. Both are references that deploy resolves.

Use `.Secret(key)` for a [credential](/docs/config). Plain text and JSON appear in plans and state. Use `.WorkerLoader` for a Worker Loader and `.VersionMetadata` for version details. To send trace events to another Worker, set `tail_consumers: ["logger"]` and export a `tail` handler from the logger.

## Reading a binding in Blood

A handler that needs `cloudflare.Env` can use the bindings you give its `.worker` call. This one forwards a request to the private service above.

```blood
@derive(cloudflare.Worker)
pub fn relay(request: notation.Request) -> notation.Response
    needs { cloudflare.Env } fails { cloudflare.BadBinding } {
    cloudflare.fetch("SERVICE", "https://service.local/orders", request)?
}
```

The reply keeps its status, headers, cookies and body. To call a named Durable Object, use `cloudflare.object_fetch("CARTS", "alice", url, request)?`.

| Binding | Calls in `cloudflare` |
| --- | --- |
| Text and Worker secrets | `text("TITLE")` |
| JSON | `json<Vec<str>>("FLAGS")?` |
| Version metadata | `version_metadata("VERSION")?` gives the ID, tag and upload timestamp |
| Secrets Store | `store_secret("KEY")` |
| KV | `kv_get("SETTINGS", key)?`, `kv_put("SETTINGS", key, value)`, `kv_delete("SETTINGS", key)` |
| R2 | `r2_get("PHOTOS", key)?`, `r2_put("PHOTOS", key, bytes)?`, `r2_delete("PHOTOS", key)` |
| R2 metadata | `r2_head("PHOTOS", key)?`, `r2_list("PHOTOS", prefix: "tea/")?` |

KV reads return optional text. R2 reads return optional bytes. A missing key gives `.None`. A binding error fails the request.

## Call a method on another Worker

A [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/) can call a Worker by method name. Declare the method on the Worker that answers the call.

```blood
@derive(cloudflare.Rpc)
pub fn add(a: u64, b: u64) -> u64 {
    a + b
}
```

```blood
let _ = cloudflare.worker("service", .Entrypoint,
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    url: false,
    methods: [add.rpc()],
)
```

Give the caller `("OPS", .Service("service"))`. In JavaScript the call is `await env.OPS.add(20, 22)`. In a Blood handler that needs `cloudflare.Env`, use `add.call(20, 22).send("OPS")?`. The compiler checks the arguments against `add` and knows that the result is a `u64`.

To call a method defined in JavaScript, give its name, arguments and result type explicitly with `cloudflare.rpc<u64>("OPS", "add", [notation.value(20u64), notation.value(22u64)])?`.

The arguments and result travel as JSON. The receiver checks the number and type of the arguments. The caller gets `cloudflare.BadBinding` if the method fails or the result has the wrong type. For streams or RPC references, use a JavaScript or TypeScript module.

A Worker with a fetch handler takes the same `methods` option on `.worker`. To keep the method name that callers use when you rename the function, write `total.rpc_with(name: .Some("add"))`. Its Blood caller uses `total.call(20, 22).named("add").send("OPS")?`.

## Receive trace events

Add `tail_consumers: ["logger"]` to the Worker you want to observe. Give the `logger` Worker `methods: [audit.tail()]` and bind a KV namespace as `LOGS`.

```blood
@derive(cloudflare.Tail)
pub fn audit(events: Vec<cloudflare.TailEvent>) needs { cloudflare.Env } {
    for event in events {
        cloudflare.kv_put("LOGS", "last-outcome", event.outcome)
    }
}
```

`TailEvent` includes the script name, outcome, logs, exceptions and event. For other [trace fields](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/), take a vector of your own type with `@derive(std.Json)` or use `Vec<std.json.Value>`.

## Load a Worker at runtime

Give a Worker the binding `("LOADER", .WorkerLoader)`. The handler can then run another Worker from source code.

```blood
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

The loaded Worker gets only the JSON values you put in `env`. Its outbound network access is off. Set `outbound: .Service("PROXY")` to route outgoing requests through a service binding of the parent, or `.Internet` to inherit the parent's network access.

Each call loads a fresh Worker unless you set `cache_id: .Some("preview-v1")`. Change the ID when the code or settings change. You can select a named `entrypoint`, set `compatibility_flags`, and set limits with `cpu_ms` and `sub_requests`. See the [Worker Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/) for the runtime behavior.
