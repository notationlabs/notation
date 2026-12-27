# Connect a handler to a service

The shop's checkout function sends orders to SQS. The service declares the operation, the function names the service it needs, and the app declares which queue to use. The same function can run in a simulation.

## Define an operation

Put the service next to the message type. The ID is part of the deployed queue's identity.

```blood [shared/services.blood]
@derive(aws.Queue)
@aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

`@derive(aws.Queue)` supplies the queue declarations and a way to provide the service. The message type here is `shop.Order`. Both sides share its JSON representation.

## Require the service

```blood [runtime/checkout.blood]
namespace shop.runtime

/// Takes an order and puts it on the queue.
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

`@derive(aws.Lambda)` makes `runtime.checkout.lambda()` and `runtime.checkout.lambda_with(...)` available to the infrastructure code. The generated entry point can decode the order, provide `shop.Orders` and turn the returned receipt or failure into a response.

## Declare the resources

The infrastructure function runs with `aws.Infra`. This part of the shop also subscribes a shipping function through the local `consume` helper.

```blood [infra/shop.blood]
let orders = Orders.queue_with(visibility_timeout: .Some(60))
consume(orders, runtime.ship.lambda_with(timeout: .Some(30), memory: .Some(256)))

let api = aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

The queue declaration offers its URL and send permission to functions that need this service. Follow the binding in `notation plan --json`. Check the function's environment and its role policy. You don't have to read an ARN or grant every Lambda access to SQS.

## Verify the contract

From `blood/examples/shop`, try both paths.

```sh [Terminal]
sim POST /orders '{"id":"1","item":"tea"}'
sim POST /orders '{"id":"2","item":"cake"}'
```

Only the first should deliver a message. The simulator provides the queue in process. [Compile](../cli/compile.md) checks the generated target program, including the live service bindings. For supported attributes and handler signatures see the [compiler reference](../reference/compiler-marks.md).
