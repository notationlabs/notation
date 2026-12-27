# SQS

The shop accepts an order before it ships. Checkout puts the order on a queue and returns a receipt. Lambda delivers the message to `ship` separately.

## Declare a queue

Define the service in a namespace that the infrastructure and the handlers can both use. The parameter of `send` gives the type of the messages. The type must implement `std.Json`.

```blood [shared/services.blood]
@derive(aws.Queue)
@aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

A handler with `needs { shop.Orders }` can call `shop.Orders.send(order)`. Deploy supplies the queue URL and adds permission to send to this queue.

In the infrastructure, call `Orders.queue()` for the defaults or `queue_with` to set options.

```blood [infra/shop.blood]
let orders = Orders.queue_with(visibility_timeout: .Some(60))
let ship = runtime.ship.lambda_with(timeout: .Some(30))
orders.subscribe(ship)
```

| Queue option | Default | Unit |
| --- | --- | --- |
| `visibility_timeout` | 30 | Seconds before an unacknowledged message can be delivered again |
| `message_retention_period` | 345600 | Seconds a message can stay in the queue |
| `delay_seconds` | 0 | Seconds to delay a new message |
| `receive_message_wait_time` | 0 | Seconds to wait on an empty queue |
| `maximum_message_size` | 1048576 | Bytes |
| `fifo` | `false` | Whether to preserve order within a message group |

The ID `orders` keeps the queue across deploys. Changing that ID can delete the old queue and its messages.

## Process batches

The generated Blood handler processes one message at a time. The mapping reports the failures in a batch, so Lambda can retry the failed messages. A consumer must accept the queue's message type. For a scalar body, mark the parameter with `@aws.Lambda(body: true)`. A handler taking a `notation.Request` can inspect the original record.

Use `subscribe_with` in place of `subscribe` to set batch size, wait time and concurrency.

```blood [infra/shop.blood]
orders.subscribe_with(
    ship,
    batch_size: .Some(100),
    maximum_batching_window: .Some(5),
    maximum_concurrency: .Some(4),
)
```

For standard queues a batch larger than ten requires a positive batching window. Set `enabled: .Some(false)` to pause the subscription while keeping the mapping.

For a FIFO queue, omit the batching window and limit the batch to ten. The generated sender puts messages into one group and assigns a fresh deduplication ID per send. The options `content_based_deduplication`, `deduplication_scope` and `fifo_throughput_limit` control the queue's FIFO settings.

## Keep failed messages

The shop uses a helper to add a dead-letter queue to each subscription. It preserves the message type and the FIFO setting.

```blood [infra/consume.blood]
namespace shop

/// Calls `handler` with each message of `queue`. A message that
/// fails 3 times moves to another queue, such as `orders-failed`.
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

`aws.queue<T>` declares a queue without creating a sending service. If a function needs to send directly to the second queue, give it its own service.

From `blood/examples/shop`, run `sim POST /orders '{"id":"1","item":"piano"}'`. Watch the message move to `orders-failed` after three unsuccessful deliveries. The [simulator](../../cli/sim.md) runs retries immediately.
