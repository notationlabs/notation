# Start

A Notation app is a Blood program. It has functions that run in the cloud, and one function that declares what they run on.

This Worker takes an order and puts it on a queue:

```blood
@derive(cloudflare.Worker)
pub fn checkout(
    orders: aws.Queue<Order>,
    order: Order,
) -> Receipt needs { aws.Queue.Send } {
    orders.send(order)
    Receipt { item: order.item.clone(), status: "accepted" }
}
```

The signature says everything that Notation needs to know:

- `orders` is a resource that the function uses.
- `order` is the request. It is always the last parameter.
- `Receipt` is the response.
- `needs` lists what the function is allowed to do.

This function declares the queue and deploys the Worker with it:

```blood
pub fn infra() needs { notation.Infra } {
    let orders = aws.queue<Order>(.{ id: "orders" })
    let api = checkout.deploy(.{ orders })
    api.route("POST /orders")
}
```

`@derive(cloudflare.Worker)` wrote `checkout.deploy`. It takes the same resources as `checkout`, by the same names.

Run a function on your machine with [the CLI](/docs/cli):

```sh
notation call checkout '{"id":"1","item":"tea"}'
```
