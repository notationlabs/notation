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

A function can also take values from the path, the query string and the headers. See [APIs](/docs/apis).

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

## :workers: Worker options

A Worker has its own URL, so it has no routes. It takes its parameters from the query string, the headers and the body.

A Worker always has options, because `compatibility_date` is required. Cloudflare runs the Worker as its runtime behaved on that date. Workers can share the same options:

```blood
let options = cloudflare.WorkerOptions {
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
}
runtime.views.record.worker(options)
runtime.views.count.worker(options)
```

If you leave the date out, the infra code doesn't compile.
