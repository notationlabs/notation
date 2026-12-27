# Lambda

Derive `aws.Lambda` on a function to let infrastructure code deploy it and connect event sources. The shop's checkout accepts a JSON order. It can send the order to a queue or reject it before sending.

::code-group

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

```blood [shared/errors.blood]
namespace shop

@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct SoldOut {
    pub item: str
}
```

::

## Declare a function

```blood [infra/shop.blood]
let _ = Orders.queue()
let checkout = runtime.checkout.lambda()
let api = aws.api(id: "shop")
api.post("/orders", checkout)
```

`checkout` needs `shop.Orders`. The queue declaration supplies its URL and the permission to send messages. The function also has an execution role. You can inspect each resource and its dependencies with [`notation graph`](../../cli/graph.md).

The handler's name usually gives the function its ID. To keep the existing ID after renaming `checkout` to `place`, use `runtime.place.lambda_with(id: .Some("checkout"))`. Reuse the returned function handle when several sources invoke the same function.

## Bind environment variables

Use `env` for values that a function needs at runtime. The generated program contains the names of the bindings. The provider supplies the values to Lambda.

::code-group

```blood [runtime/greeting.blood]
@derive(aws.Lambda)
pub fn greeting() -> str needs { aws.Env } fails { aws.MissingVariable } {
    let title = aws.Env.get("TITLE")?
    "Welcome to $title"
}
```

```blood [infra/shop.blood]
let page = runtime.greeting.lambda_with(env: [("TITLE", .Text("Shop"))])
let key = notation.env(id: "api-key", key: "SHOP_API_KEY", version: .Some("v1"))
page.add_env([("API_KEY", .Secret(key))])
```

::

Use `.Output(ref)` for another resource's output, `.Joined(parts)` for text assembled from outputs, `.Derived(label)` for a [calculated string](../../core/outputs-and-contributions.md#transform-an-output) and `.Secret(key)` for a [credential](../../core/secrets.md). Use a different name for each binding. Lambda limits the serialized environment to 4,096 bytes. `aws.Env.get` fails with `aws.MissingVariable` for a name outside the declaration.

With a [credential](../../core/secrets.md), state records the source and version. Changing a different variable preserves the current secret in Lambda. Drift detection can see that a key disappeared. It cannot tell that someone replaced the value under the same key. To restore that value, change the credential version and deploy again.

The simulator can read text bindings. It stops when a handler asks it for an unresolved output or a credential. Use a test value in the declaration for that exercise.

## Grant permissions

A service such as `shop.Orders` supplies its own grant. When deploying an external handler that calls SQS itself, bind the URL and grant the action on the same queue.

```blood [infra/notify.blood]
let orders = Orders.queue()
let notify = aws.lambda(
    id: "notify",
    code: .File("external/notify.mjs"),
    env: [("ORDERS_URL", .Output(orders.url()))],
    policy: [orders.grant([.SendMessage])],
)
```

You can pass the handle to another module and call `notify.add_policy([aws.grant(["sqs:GetQueueAttributes"], orders.arn())])`. Each item in `policy` is an IAM statement. Use `notation.value` with a custom statement for additional fields such as a condition. Grant access to the specific resource the function uses.

## Set limits

```blood [infra/shop.blood]
let ship = runtime.ship.lambda_with(
    timeout: .Some(30), memory: .Some(256), concurrency: .Some(4),
)
```

| Option | Meaning when supplied | When omitted |
| --- | --- | --- |
| `timeout` | Seconds per invocation | 3 seconds |
| `memory` | Memory in MB | 128 MB |
| `concurrency` | Reserved concurrent invocations | No individual reservation |

For a queue consumer, keep the [visibility timeout](./sqs.md) long enough for processing. For an event handler, check the [rule's retry settings](./event-bridge.md).

## Results and errors

An HTTP handler returns a JSON value or a `notation.Response`. `SoldOut` above becomes a 409 response containing the item. The [API guide](./api-gateway.md) covers request decoding and response headers.

For SQS a failed message can be retried. The handler's return value does not acknowledge any other message. Use [`sim`](../../cli/sim.md) to check that the failing path is safe to repeat.

## Deploy existing code

An app can also deploy a file, a ZIP archive or a [bundle](../../authoring/bundles.md). Paths are relative to the app.

```blood [infra/prices.blood]
let lookup = aws.lambda(
    id: "lookup",
    code: .File("external/prices.py"),
    runtime: "python3.12",
    handler: "lookup",
)
api.get("/prices/{item}", lookup)
```

Deploy archives `prices.py` as `prices.py.zip` and sets the handler to `prices.lookup`. Use `.Zip("external/prices.zip")` for an archive that already has the right layout. Defaults for external functions are `nodejs22.x` and `handler`. They receive the original AWS event. Use `aws.lambda_for<Order>` to specify the message type that a subscription will send.

## Build for Lambda

[Compile](../../cli/compile.md) builds each Blood handler as an arm64 Linux executable called `bootstrap` and packages it for `provided.al2023`. When [switching from TypeScript](../../core/moving-from-typescript.md), expect the architecture, runtime, handler and code archive to change. Check that the plan retains the function ID and the resources that point to it.
