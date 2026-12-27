# Modules

Notation Deploy separates a Blood application into **infra**, **runtime**, and **shared** directories so infrastructure declarations and deploy-time code stay distinct from compiled handler binaries and Workers.

This AWS example pairs shared types and a queue service with a handler in `runtime/` and resource wiring in `infra/`:

::code-group

```blood [runtime/checkout.blood]
namespace shop.runtime

@derive(notation.aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } fails { shop.SoldOut } {
    if order.item == "cake" {
        fail shop.SoldOut { item: order.item.clone() }
    }
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

```blood [infra/shop.blood]
namespace shop

pub fn infra() needs { notation.aws.Infra } {
    let orders = Orders.queue_with(visibility_timeout: .Some(60))
    let api = notation.aws.api(id: "shop")
    api.post("/orders", runtime.checkout.lambda())
}
```

```blood [shared/schema.blood]
namespace shop

@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}

@derive(std.Json)
pub struct Receipt {
    pub item: str
    pub status: str
}
```

```blood [shared/services.blood]
namespace shop

@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

::

## Module roles

Deploy organizes files by convention across three directories:

| Directory | Description |
| :--- | :--- |
| `infra/` | Declares APIs, queues, namespaces, routes, and permissions using `notation.aws.Infra` or `notation.cloudflare.Infra` |
| `runtime/` | Defines handler functions derived with `notation.aws.Lambda` or `notation.cloudflare.Worker` |
| `shared/` | Holds JSON structs, error types, service interfaces, and pure helpers shared by both |

## Namespaces and default IDs

Blood resolves declarations by namespace rather than file path. Files in `infra/` typically declare the root app namespace such as `namespace shop`, and handlers live under `namespace shop.runtime` or nested namespaces below it.

Multiple files can share a namespace, and multiple handlers can live in one file:

```blood [runtime/views.blood]
namespace shop.runtime.views

@derive(notation.cloudflare.Worker)
pub fn record(visit: shop.Visit) -> u64 needs { shop.ViewCounts } {
    let total = (shop.ViewCounts.get(visit.page) ?? 0) + 1
    shop.ViewCounts.put(visit.page, total)
    total
}

@derive(notation.cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

Each derived function compiles to its own Worker. Deploy builds default resource IDs from the path segments after `runtime`, converting camel case to kebab case – so `shop.runtime.views.record` becomes `views-record` and `shop.runtime.views.count` becomes `views-count`. Moving a file without changing its namespace preserves those IDs.

## Sharing a service across handlers

Several handlers can share the same backing resource while exposing narrower capabilities to each handler. For example, a read-only nested service restricts `count` from calling `put`:

```blood [shared/services.blood]
namespace shop

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

Declare the namespace once with `ViewCounts.kv()`. Both handlers bind to the same `view-counts` namespace, while the Blood compiler enforces that `count` can only call `get`. The underlying Cloudflare KV binding itself still grants namespace access at runtime.

## Crossing boundaries

The declaration program runs on the machine invoking the CLI and collects your resource graph. Each deployed Lambda or Worker is a separate compiled program rooted at its generated `<fn>.handle` entry point, providing live layers for every service listed in the handler's `needs` clause.

Handlers can only request application services plus the runtime environment service for their platform (`notation.aws.Env` for Lambda, `notation.cloudflare.Env` for Workers). Infrastructure services such as `notation.aws.Infra` or `notation.cloudflare.Infra` cannot appear in a handler's `needs` clause.

## Passing deploy values

Values produced during deployment – such as queue URLs, Worker URLs, or secrets – do not exist until apply time. Project them into handler environments with `env` on Lambda or `bindings` on Workers:

::code-group

```blood [infra/orders.blood (AWS)]
let orders = Orders.queue()
let checkout = runtime.checkout.lambda_with(
    env: [
        ("ORDER_PREFIX", .Text("ord")),
        ("ORDER_QUEUE_URL", .Output(orders.url())),
    ],
)
```

```blood [runtime/checkout.blood (AWS)]
@derive(notation.aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders, notation.aws.Env } fails { notation.aws.MissingVariable } {
    let prefix = notation.aws.Env.get("ORDER_PREFIX")?
    shop.Orders.send(order)
    shop.Receipt { item: "$prefix-${order.item}", status: "accepted" }
}
```

```blood [infra/api.blood (Cloudflare)]
let cache = notation.cloudflare.kv_namespace(id: "orders-cache", title: "orders-cache")
let options = notation.cloudflare.WorkerOptions {
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [
        ("ORDERS_CACHE", .Kv(cache)),
        ("MAX_RETRIES", .Json(notation.value(3))),
    ],
}
runtime.api.worker(options)
```

```blood [runtime/api.blood (Cloudflare)]
@derive(notation.cloudflare.Worker)
pub fn api(key: str) -> Option<str> needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    notation.cloudflare.kv_get("ORDERS_CACHE", key)?
}
```

::

On AWS, `notation.aws.Env.get` reads only variables declared for that function. During local simulation, `notation.aws.Env.Sim` returns `.Text` values and stops if a handler requests an undeployed `.Output` value.
