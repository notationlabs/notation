# AWS SQS

Decouple background work with Amazon SQS standard and FIFO queues, dead-letter queues, JSON message schemas, and automatic Lambda consumer subscriptions using Notation Deploy.

For project setup, AWS credentials, and IAM deploy permissions, see [AWS Overview](./overview.md).

Declare a queue service in `shared/`, a producer and consumer Lambda in `runtime/`, and wire them together in `infra/`. The parameter type of `send` defines the queue's message type and must implement `std.Json`:

::code-group

```blood [shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct Order {
    pub order_id: str
    pub quantity: u64
}

@derive(std.Json)
pub struct Receipt {
    pub order_id: str
    pub status: str
}

@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

/// Accepts an order and queues it for fulfilment.
@derive(notation.aws.Lambda)
pub fn create_order(order: orders.Order) -> orders.Receipt needs { orders.Orders } {
    orders.Orders.send(order)
    orders.Receipt { order_id: order.order_id.clone(), status: "accepted" }
}

/// Processes one queued order message.
@derive(notation.aws.Lambda)
pub fn fulfill(order: orders.Order) -> str {
    "fulfilled ${order.order_id}"
}
```

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let orders = Orders.queue_with(visibility_timeout: .Some(60))
    let fulfill = runtime.fulfill.lambda_with(timeout: .Some(30))
    orders.subscribe(fulfill)

    let api = notation.aws.api(id: "orders")
    api.post("/orders", runtime.create_order.lambda())
}
```

::

`Orders.queue()` or `Orders.queue_with(...)` supplies the queue URL environment variable and `sqs:SendMessage` permission to every Lambda with `needs { orders.Orders }`. Calling `orders.subscribe(fulfill)` creates the event source mapping and grants `sqs:ReceiveMessage`, `sqs:DeleteMessage`, and `sqs:GetQueueAttributes` to `fulfill`.

The service ID `orders` identifies the queue across deployments. Changing that ID replaces the queue and can drop unread messages.

## Process batches and handle failures

Deploy configures every SQS event source mapping with `ReportBatchItemFailures`. Your Blood handler processes one message at a time, and any failed message is reported back to SQS in `batchItemFailures` so Lambda deletes valid messages from the same batch while retrying only the failures.

A consumer function must accept the queue's message type. For scalar message bodies such as `u64` or `str`, annotate the parameter with `@notation.aws.Lambda(body: true)`. Take `notation.Request` to inspect the original SQS record in `request.event`.

Use `subscribe_with()` to tune batching and polling concurrency:

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let orders = Orders.queue()
    let fulfill = runtime.fulfill.lambda_with(timeout: .Some(30))
    orders.subscribe_with(
        fulfill,
        batch_size: .Some(100),
        maximum_batching_window: .Some(5),
        maximum_concurrency: .Some(4),
    )
}
```

On standard queues, setting `batch_size` above `10` requires a positive `maximum_batching_window`. Pass `enabled: .Some(false)` to pause polling without deleting the event source mapping.

When a producer using the live `Orders.Live` layer fails to send a message to SQS, it writes the error to stderr and aborts the invocation so Lambda records the call as failed.

## Dead-letter queues

Use `notation.aws.queue<T>(...)` to declare a queue that functions do not send to directly, then attach it with `dead_letters()`. Write a helper function to keep the message type and FIFO setting consistent:

```blood [infra/consume.blood]
namespace orders

/// Subscribes a handler to a queue and moves messages that fail 3 times to a dead-letter queue.
pub fn consume<T>(
    queue: notation.aws.QueueNode<T>,
    handler: notation.aws.Function<T>,
) needs { notation.aws.Infra } {
    let failed = notation.aws.queue<T>(
        id: "${queue.id}-failed",
        fifo: queue.fifo,
    )
    queue.dead_letters(failed, after: 3)
    queue.subscribe(handler)
}
```

Primary and dead-letter queues must both be standard or both be FIFO; Deploy refuses mismatched pairs at plan time. If a function needs to send directly to a secondary queue, declare a separate `@derive(notation.aws.Queue)` service for it.

Test retry and dead-letter routing locally with `sim`. The simulator runs retries immediately until the message moves to the dead-letter queue:

```sh [Terminal]
sim POST /orders '{"order_id":"ord_1","quantity":2}'
```

## FIFO queues

Set `fifo: .Some(true)` to preserve message ordering and optionally enable content-based deduplication or high-throughput message-group settings:

```blood [infra/ledger.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let ledger = Ledger.queue_with(
        fifo: .Some(true),
        content_based_deduplication: .Some(true),
        deduplication_scope: .Some(.MessageGroup),
        fifo_throughput_limit: .Some(.PerMessageGroupId),
    )
    ledger.subscribe_with(runtime.record.lambda(), batch_size: .Some(10))
}
```

Omit `.fifo` from the queue `id` because dots are not valid logical ID characters. Deploy appends `.fifo` to the physical SQS queue name automatically within AWS's 80-character limit.

The generated `Live` layer sends FIFO messages in one message group (`"all"`) with a fresh SHA-256 deduplication ID derived from the body and clock so repeated identical sends remain distinct unless your external producer supplies deduplication IDs. When a FIFO batch item fails during Lambda execution, the runtime adapter marks that message and every subsequent message in the same batch as failed so ordering stays intact.

On FIFO queues, `batch_size` cannot exceed `10`, and `maximum_batching_window` cannot be supplied. Changing `fifo` after creation replaces the queue.

## External producers and consumers

When an external function sends to or reads from a queue, bind `queue.url()` into its environment and pass `queue.grant(...)` in its IAM policy:

```blood [infra/external.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let orders = Orders.queue()
    let worker = notation.aws.lambda_for<Order>(
        id: "external-worker",
        code: .File("external/worker.mjs"),
        env: [("ORDERS_QUEUE_URL", .Output(orders.url()))],
        policy: [orders.grant([.SendMessage, .GetQueueAttributes])],
    )
    orders.subscribe(worker)
}
```

## If Notation cannot confirm a queue

Before creating a queue, Notation looks up its URL by name. SQS can also report `QueueDoesNotExist` when the caller lacks access. **Check the queue name, AWS region and the deploying identity's `sqs:GetQueueUrl` permission** before retrying.

A successful lookup without a `QueueUrl` leaves the outcome uncertain. Notation stops. Check the queue in SQS before retrying, especially if a previous deploy lost its reply.

## Reference

### Derive outputs

`@derive(notation.aws.Queue)` with `@notation.aws.Queue(id: "...")` on a top-level service with one `fn send(message: T)` operation generates:

| Item | Description |
| :--- | :--- |
| `{Service}.Sim` | Simulator layer emitting a `Send` effect |
| `{Service}.Live` | Live Lambda layer calling `AmazonSQS.SendMessage` |
| `{Service}.queue()` | Declares the queue with default `notation.aws.QueueOptions` |
| `{Service}.queue_with(options)` | Declares the queue with custom `notation.aws.QueueOptions` |

The live layer reads the queue URL from the environment variable named by replacing `-` with `_` in the queue `id`.

### Queue options

`notation.aws.QueueOptions` configures `{Service}.queue_with(...)`, and `notation.aws.NamedQueueOptions` adds a required `id: str` field for `notation.aws.queue<T>(...)`:

| Option | Description |
| :--- | :--- |
| `fifo` | Enables a FIFO queue when set to `.Some(true)` |
| `visibility_timeout` | Seconds a received message remains hidden from other consumers |
| `message_retention_period` | Seconds SQS retains a message before expiring it |
| `delay_seconds` | Seconds before a newly sent message becomes visible |
| `receive_message_wait_time` | Long-polling wait duration in seconds |
| `maximum_message_size` | Maximum message body size in bytes |
| `content_based_deduplication` | Enables SHA-256 body deduplication on FIFO queues |
| `deduplication_scope` | Deduplication scope on FIFO queues |
| `fifo_throughput_limit` | Throughput quota mode on FIFO queues |

Numeric ranges and SQS defaults:

- `visibility_timeout` accepts `0` to `43200` seconds and defaults to `30`.
- `message_retention_period` accepts `60` to `1209600` seconds and defaults to `345600`.
- `delay_seconds` accepts `0` to `900` seconds and defaults to `0`.
- `receive_message_wait_time` accepts `0` to `20` seconds and defaults to `0`.
- `maximum_message_size` accepts `1024` to `1048576` bytes and defaults to `1048576`.

Removing an optional queue attribute in a later deploy resets that attribute to its SQS default. Removing `dead_letters()` clears `RedrivePolicy`.

### FIFO enums and validation

`notation.aws.DeduplicationScope` and `notation.aws.FifoThroughputLimit` select FIFO behavior:

| Enum variant | Description |
| :--- | :--- |
| `DeduplicationScope.Queue` | Deduplicates across the entire FIFO queue |
| `DeduplicationScope.MessageGroup` | Deduplicates within each message group |
| `FifoThroughputLimit.PerQueue` | Applies throughput limits per queue |
| `FifoThroughputLimit.PerMessageGroupId` | Applies throughput limits per message group |

Setting `content_based_deduplication`, `deduplication_scope`, or `fifo_throughput_limit` without `fifo: .Some(true)` fails planning. Setting `fifo_throughput_limit: .Some(.PerMessageGroupId)` requires `deduplication_scope: .Some(.MessageGroup)`.

### QueueNode methods

`notation.aws.QueueNode<T>` derives `Copy` and exposes `id`, `fifo`, and these methods:

| Method | Description |
| :--- | :--- |
| `queue.url()` | Output reference for `QueueUrl` |
| `queue.arn()` | Output reference for `QueueArn` |
| `queue.grant(actions)` | IAM `Allow` statement scoped to `QueueArn` |
| `queue.dead_letters(failed, after: n)` | Contributes `RedrivePolicy` moving failed messages to `failed` |
| `queue.subscribe(function)` | Creates an event source mapping with default options |
| `queue.subscribe_with(function, options)` | Creates an event source mapping with `notation.aws.SubscribeOptions` |

### Subscribe options

`notation.aws.SubscribeOptions` configures `subscribe_with()`:

| Option | Description |
| :--- | :--- |
| `batch_size` | Maximum messages Lambda delivers per invocation |
| `maximum_batching_window` | Seconds Lambda waits to gather a batch |
| `maximum_concurrency` | Maximum concurrent Lambda instances polling the queue |
| `enabled` | Controls whether polling is active |

`batch_size` accepts `1` to `10000` on standard queues and `1` to `10` on FIFO queues, defaulting to `10`. `maximum_batching_window` accepts `0` to `300` on standard queues and is refused when supplied on FIFO queues. `maximum_concurrency` accepts `2` to `1000`.

### IAM actions

`notation.aws.SqsAction` variants accepted by `queue.grant(actions)`:

| Variant | IAM action |
| :--- | :--- |
| `.SendMessage` | `sqs:SendMessage` |
| `.ReceiveMessage` | `sqs:ReceiveMessage` |
| `.DeleteMessage` | `sqs:DeleteMessage` |
| `.ChangeMessageVisibility` | `sqs:ChangeMessageVisibility` |
| `.GetQueueAttributes` | `sqs:GetQueueAttributes` |
| `.GetQueueUrl` | `sqs:GetQueueUrl` |
| `.PurgeQueue` | `sqs:PurgeQueue` |

`subscribe()` and `subscribe_with()` automatically grant `sqs:ReceiveMessage`, `sqs:DeleteMessage`, and `sqs:GetQueueAttributes` to the consumer Lambda's execution role.
