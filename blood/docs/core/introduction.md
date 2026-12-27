# Introduction

A Notation app is a Blood program that describes what runs in your cloud account. The CLI compares that description with the resources from the last deploy. You can inspect the proposed changes, deploy them and later remove the whole stage.

::facts

- Distribution: Source checkout
- Language: Blood 0.0.23
- Targets: AWS Lambda and Cloudflare Workers
- State: SQLite or a shared Cloudflare store

::

## A request and a message

In the shop example, a customer orders tea. The checkout Lambda puts the order on an SQS queue and returns a receipt. A second Lambda takes the message off the queue and ships the order.

Give the order a shape that both functions can read.

```blood [schema.blood]
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}
```

The queue is a Blood service. Checkout needs just one operation on it.

```blood [services.blood]
@derive(aws.Queue)
@aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

The handler declares its dependencies and the error that a customer can receive.

```blood [checkout.blood]
@derive(aws.Lambda)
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

The same `needs { shop.Orders }` tells the compiler what to provide to checkout and tells Notation which queue the deployed function can send to. The [simulator](../cli/sim.md) supplies an in-memory implementation. On AWS, Notation supplies the queue URL and grants permission to send messages.

## The infrastructure

The app connects the functions to the queue and the API.

```blood [shop.blood]
let orders = Orders.queue_with(visibility_timeout: .Some(60))
consume(orders, runtime.ship.lambda_with(timeout: .Some(30), memory: .Some(256)))

let api = aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

`consume` is [a function in the shop](./declarations.md). It declares the subscription and a dead-letter queue. A queue of `Order` needs a handler that accepts an `Order`. The compiler checks that connection.

## Try it

Follow the [quickstart](./quickstart.md) to run the shop locally. For a deployment you already manage in TypeScript, start with [Moving from TypeScript](./moving-from-typescript.md). You can change the declaration language and the deployment engine independently.
