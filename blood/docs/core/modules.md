# Modules

Open `blood/examples/shop`. You can trace a request from the route to its handler in three directories.

| Directory | Start here | What runs there |
| --- | --- | --- |
| `infra/` | `shop.blood` | Declares the API, handlers, queue and stores |
| `runtime/` | `checkout.blood` | Accepts an order and sends a message |
| `shared/` | `schema.blood` and `services.blood` | Defines the data and operations the other files use |

## Follow a name

Blood resolves names through namespaces. The infrastructure files use `namespace shop`. Checkout lives in `namespace shop.runtime`. From the infrastructure code, `runtime.checkout` names that function and `runtime.checkout.lambda()` declares a Lambda that runs it.

Several files can share a namespace, and several handlers can share a file. The shop puts the two handlers that count visits together.

```blood [views.blood]
namespace shop.runtime.views

/// Adds a visit to the page's count.
@derive(cloudflare.Worker)
pub fn record(visit: shop.Visit) -> u64 needs { shop.ViewCounts } {
    let total = (shop.ViewCounts.get(visit.page) ?? 0) + 1
    shop.ViewCounts.put(visit.page, total)
    total
}

/// Returns how many visits the page has had.
@derive(cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

Each handler becomes a separate Worker. The nested namespace gives them the default IDs `views-record` and `views-count`. Moving a file without changing its namespace leaves these names intact.

## Share an operation

Both Workers read the same store. Only `record` needs to write to it. A smaller service exposes just the operation that `count` needs.

```blood [services.blood]
@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}

@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

Declare the namespace once with `ViewCounts.kv()`. Both handlers get a binding. The compiler checks calls against the operations in each service. The Cloudflare binding itself still grants access to the namespace.

## Where the code runs

The declaration program runs on the machine invoking the CLI. For an actual request the CLI has built a different program rooted at a handler. That program supplies the services listed in `needs`. The [module boundaries reference](../reference/module-boundaries.md) covers the allowed services and the generated entry points.
