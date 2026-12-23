# Start

A Notation app is a Blood program. It has functions that run in the cloud, and a function that declares what they run on.

This Lambda function takes an order and puts it on a queue:

```blood
@derive(aws.Lambda)
pub fn checkout(
    orders: aws.Queue<Order>,
    order: Order,
) -> Receipt needs { aws.Queue.Send } {
    orders.send(order)
    Receipt { item: order.item.clone(), status: "accepted" }
}
```

Notation reads the signature:

- `orders` is a resource that the function uses.
- `order` is the request. It is always the last parameter.
- `Receipt` is the response.
- `needs` lists what the function is allowed to do.

This function declares the queue and an HTTP API, and deploys the Lambda function with them:

```blood
pub fn infra() needs { notation.Infra } {
    let orders = aws.queue<Order>(.{ id: "orders" })
    let api = aws.api(.{ id: "shop" })
    api.post("/orders", checkout.deploy(.{ orders }))
}
```

`@derive(aws.Lambda)` wrote `checkout.deploy`. It takes the same resources as `checkout`, by the same names.

See what a deploy would create with [the CLI](/docs/cli):

```sh
notation plan
```
