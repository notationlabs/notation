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

## Create a project

From a checkout with the TypeScript packages built, use the starter to create a Blood app in the pnpm workspace. It builds the CLI and simulator with Blood 0.0.23 and a C compiler.

```sh
node packages/create-notation/dist/index.js examples/todos --blood --workspace
cd examples/todos
pnpm run plan
pnpm run sim GET /todos
```

Edit the route in `app/infra/api.blood` or the handler in `app/runtime/todos.blood`. The [simulator](/docs/simulator) returns a sample todo without calling the API. With `--live`, the app uses AWS and a [shared state store](/docs/config) on Cloudflare.
