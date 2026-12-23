# Start

A Notation app is a Blood program. It has functions that run in the cloud, and a function that declares what they run on.

This Lambda function takes an order and puts it on a queue:

```blood
@derive(aws.Lambda)
pub fn checkout(
    orders: aws.Queue<shop.Order>,
    order: shop.Order,
) -> shop.Receipt needs { aws.Queue.Send } {
    orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

Notation reads the signature:

- `orders` is a resource that the function uses.
- `order` is the request. It is always the last parameter.
- `Receipt` is the response.
- `needs` lists what the function is allowed to do.

This function declares the infrastructure. It has a queue, an HTTP API, and the Lambda function that connects them:

```blood
pub fn infra() needs { aws.Infra } {
    let orders = aws.queue<Order>(.{ id: "orders" })
    let api = aws.api(.{ id: "shop" })
    api.post("/orders", runtime.checkout.lambda(.{ orders }))
}
```

`@derive(aws.Lambda)` wrote `checkout.lambda`, which declares the Lambda function. It takes the same resources as `checkout`, by the same names.

Infra code only declares resources. The CLI compares them with what is deployed, and `notation deploy` makes the changes.

See what it would create with [the CLI](/docs/cli):

```sh
notation plan
```
