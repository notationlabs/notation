# Functions

A function that runs in the cloud has a derive, which says where it runs:

| Derive | Runs on |
|---|---|
| `@derive(aws.Lambda)` | AWS Lambda |
| `@derive(cloudflare.Worker)` | Cloudflare Workers, on a workers.dev URL |

This one runs on Lambda:

```blood
namespace shop.runtime

@derive(aws.Lambda)
pub fn checkout(
    orders: aws.Queue<shop.Order>,
    order: shop.Order,
) -> shop.Receipt needs { aws.Queue.Send } {
    orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

The derive adds `checkout.lambda`. Infra code calls it to add the function to the infrastructure:

```blood
runtime.checkout.lambda(.{ orders })
```

On a Worker, the derive adds `.worker` instead. The function's ID is its name, `checkout`. See [Layout](/docs/layout) for functions in a nested namespace.

## Events and results

The event and the result are JSON, so their types derive `std.Json`:

```blood
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}
```

## Resources

The last parameter is the event. Every parameter before it is a resource, which infra code passes by the same name. `checkout` has the parameter `orders`, so `checkout.lambda` takes `.{ orders }`.

If you leave out `orders`, or pass a queue of another type, the infra code doesn't compile.

A Lambda function takes AWS resources, and a Worker takes Cloudflare resources. A Lambda function with a `cloudflare.Kv` parameter doesn't compile.

## Lambda options

To set options, use `lambda_with`:

```blood
runtime.ship.lambda_with(.{}, .{
    timeout: .Some(30),
    memory: .Some(256),
})
```

| Option | Unit | Lambda's default |
|---|---|---|
| `timeout` | Seconds | 3 |
| `memory` | Megabytes | 128 |

## Worker options

A Worker always has options, because `compatibility_date` is required. Cloudflare runs the Worker as its runtime behaved on that date. Workers can share the same options:

```blood
let options = cloudflare.WorkerOptions {
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
}
runtime.views.record.worker(.{ counts }, options)
runtime.views.count.worker(.{ counts }, options)
```

If you leave the date out, the infra code doesn't compile.
