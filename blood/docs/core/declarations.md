# Declarations

Infrastructure code runs once to describe a graph. A call such as `Orders.queue()` adds a resource and returns a handle to it. The handle can refer to a queue that has never existed in AWS.

## Connect a producer and a consumer

Start with the shop's queue. Checkout sends orders to it and shipping consumes them.

```blood [shop.blood]
pub fn infra() needs { aws.Infra, cloudflare.Infra } {
    let orders = Orders.queue_with(visibility_timeout: .Some(60))
    consume(orders, runtime.ship.lambda_with(timeout: .Some(30), memory: .Some(256)))

    let api = aws.api(id: "shop")
    api.get("/prices/{item}", runtime.price.lambda())
    api.post("/orders", runtime.checkout.lambda())

    let options = cloudflare.WorkerOptions {
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
    }
    runtime.views.record.worker(options)
    runtime.views.count.worker(options)
    ViewCounts.kv()
}
```

`runtime.checkout.lambda()` declares the function. Its `needs { shop.Orders }` gives Notation the connection to the queue. `api.post` connects that same function to a route. Neither call takes an order or invokes the handler.

## Reuse a group of declarations

The shop gives its consumer a dead-letter queue. This is the whole `consume` function.

```blood [consume.blood]
pub fn consume<T>(
    queue: aws.QueueNode<T>,
    handler: aws.Function<T>,
) needs { aws.Infra } {
    let failed = aws.queue<T>(
        id: "${queue.id}-failed",
        fifo: queue.fifo,
    )
    queue.dead_letters(failed, after: 3)
    queue.subscribe(handler)
}
```

The type parameter `T` ties the message type of both queues to the input of the Lambda. The function works for a second queue if you pass a different handle and a handler that accepts the new message type.

The new queue gets an ID based on the original one. With `orders` as input, the block declares `orders-failed`. Running the block twice for the same source would declare the same resource twice. Notation reports that when it collects the graph.

## Decide what belongs in the graph

Use normal Blood conditions and loops around declarations. Keep the IDs stable for the resources you want to keep. If a condition starts omitting a tracked resource, the next deploy can [delete it](./reconciliation.md).

Values supplied by a provider become available later. To use a queue URL or a Worker name in another declaration, pass a [reference](./outputs-and-contributions.md).
