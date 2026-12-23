# Functions

A derive on a function makes it deployable:

| Derive | Runs on | `deploy` returns |
|---|---|---|
| `@derive(cloudflare.Worker)` | Cloudflare Workers | `cloudflare.Endpoint<E>` |
| `@derive(aws.Lambda)` | AWS Lambda | `aws.Function<E>` |

`E` is the type of the last parameter. The function's name is its ID.

## Events and results

The event and the result are JSON, so their types derive `std.Json`:

```blood
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}
```

A function that is sent an event of another shape fails before your code runs.

## Resources

Every parameter before the event is a resource. The derive turns those parameters into the fields that `deploy` takes:

```blood
@derive(aws.Lambda)
pub fn ship(
    receipts: cloudflare.Kv<Receipt>,
    order: Order,
) -> Receipt needs { cloudflare.Kv.Write } {
    let receipt = Receipt { item: order.item.clone(), status: "shipped" }
    receipts.put(order.id, receipt)
    receipt
}
```

```blood
let shipper = ship.deploy(.{ receipts })
```

If you leave out `receipts`, or pass a store of another type, the infra code doesn't compile.

## Routes

`route` sends HTTP requests to a Worker:

```blood
api.route("POST /orders")
```
