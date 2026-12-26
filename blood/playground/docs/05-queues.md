# :sqs: Queues

An SQS queue is a service with the operation `send`. The parameter gives the type of the messages. It must implement `std.Json`.

```blood
@derive(aws.Queue)
@aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

The ID identifies the queue across deploys. If you change it, the next deploy makes a new queue and deletes the old one.

Infra code declares the queue with `queue`, or with `queue_with` to set options:

```blood
let orders = Orders.queue_with(visibility_timeout: .Some(60))
```

| Option | Unit | SQS's default |
|---|---|---|
| `visibility_timeout` | Seconds | 30 |
| `message_retention_period` | Seconds | 345600, which is 4 days |
| `delay_seconds` | Seconds | 0 |
| `receive_message_wait_time` | Seconds | 0 |
| `maximum_message_size` | Bytes | 1048576 |
| `fifo` | `true` or `false` | `false` |

A FIFO queue can also have `content_based_deduplication`, `deduplication_scope` and `fifo_throughput_limit`. AWS describes them in [its guide to FIFO queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fifo-queues.html).

A value that SQS would refuse stops the plan:

```text
the queue orders has visibility_timeout: 50000, but it must be from 0 to 43200
```

## Send

A function that needs the service can send to the queue:

```blood
shop.Orders.send(order)
```

## Receive

`subscribe` calls a Lambda function with each message:

```blood
orders.subscribe(runtime.ship.lambda())
```

The type must match. For a queue of numbers, use `body` to read each number from the message. You can also take a `notation.Request` for the original SQS record.

```blood
@derive(aws.Lambda)
pub fn count(@aws.Lambda(body: true) quantity: u64) -> u64 {
    quantity
}
```

If `ship` fails, the message goes back to the queue. Lambda sends several messages at once, and only those that failed go back.

`subscribe_with` sets options. This sends up to 100 messages at once, and waits up to 5 seconds for them:

```blood
orders.subscribe_with(
    runtime.ship.lambda(),
    batch_size: .Some(100),
    maximum_batching_window: .Some(5),
)
```

`maximum_concurrency` limits how many copies of `ship` read the queue at the same time, and `enabled: .Some(false)` stops `ship` from reading it.

## Dead letters

A message that keeps failing can move to another queue. Here it moves to `failed` after it has been received 3 times:

```blood
let failed = aws.queue<Order>(id: "orders-failed")
orders.dead_letters(failed, after: 3)
```

`aws.queue` declares a queue without a service, so it needs an ID and the type of its messages. Functions can't send to it. If a function has to, make it a service like `Orders`.

If you do this for every queue, write a [building block](/docs/blocks).
