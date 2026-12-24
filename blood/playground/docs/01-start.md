# Start

A Notation app is a Blood program. It has functions that run in the cloud, and a function that declares what they run on.

The shop has a queue of orders. In Blood, something outside the program is a service, so the queue is a service with the operation `send`:

```blood
@derive(aws.Queue)
@aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

This Lambda function takes an order and puts it on the queue:

```blood
@derive(aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } {
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

The signature says everything that Notation has to know:

- `order` is the request.
- `shop.Receipt` is the response.
- `needs` lists the services that the function uses.

This function declares the infrastructure:

```blood
pub fn infra() needs { aws.Infra } {
    Orders.queue()
    let api = aws.api(id: "shop")
    api.post("/orders", runtime.checkout.lambda())
}
```

The derives wrote `Orders.queue`, which declares the queue, and `checkout.lambda`, which declares the Lambda function. Notation connects the two, because `checkout` needs `Orders`.

Infra code only declares resources. The CLI compares them with what is deployed, and `notation deploy` makes the changes.

See what it would create with [the CLI](/docs/cli):

```sh
notation plan
```
