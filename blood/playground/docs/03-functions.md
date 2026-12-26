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
        ("FLAGS", .Json(notation.value(["preview"]))),
    ],
)
home.add_bindings([("ORIGIN", .Output(home.url()))])
```

The service can be private. Its caller uses `env.SERVICE.fetch(request)`. The home page can read its own workers.dev URL as `env.ORIGIN`. `home.script_name()` gives the generated name. Both are references that deploy resolves.

Use `.Secret(key)` for a [credential](/docs/config). Plain text and JSON appear in plans and state. Use `.WorkerLoader` for a Worker Loader and `.VersionMetadata` for version details. To send trace events to another Worker, set `tail_consumers: ["logger"]` and export a `tail` handler from the logger.
