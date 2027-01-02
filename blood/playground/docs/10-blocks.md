# Building blocks

Infra code is made of functions, so you can put a pattern that you repeat in a function of your own.

This one connects a queue to the function that handles its messages. It also gives the queue a dead-letter queue:

```blood
pub fn consume<T>(
    queue: aws.QueueNode<T>,
    handler: aws.Function<T>,
) needs { aws.Infra } {
    let failed = aws.queue<T>(id: "${queue.id}-failed", fifo: queue.fifo)
    queue.dead_letters(failed, after: 3)
    queue.subscribe(handler)
}
```

An app uses it in one line:

```blood
consume(Orders.queue(), runtime.ship.lambda())
```

This declares the queue `orders`, the queue `orders-failed`, the function `ship` and the mapping between them.

- `T` is the type of the messages. `consume` works for any queue, but the infra code only compiles if `ship` takes what the queue has.
- `needs { aws.Infra }` says that the block declares AWS resources. A block that also declares a Worker needs `cloudflare.Infra` too.
- The IDs in a block come from what it is given. So an app can use `consume` for several queues.

If two resources get the same ID, `notation plan` stops:

```text
the infra code declares sqs-queue:orders-failed more than once
```

## Options

A block takes options in the same way as `aws.api`. The last parameter is a struct:

```blood
pub struct ConsumeOptions {
    pub attempts: u64
}

pub fn consume<T>(
    queue: aws.QueueNode<T>,
    handler: aws.Function<T>,
    options: ConsumeOptions,
) needs { aws.Infra } {
```

The caller writes the fields as named arguments:

```blood
consume(Orders.queue(), runtime.ship.lambda(), attempts: 5)
```

## Blocks with their own functions

A block can also bring functions and services. This one keeps a log, with a queue and the function that writes the entries:

```blood
namespace audit

@derive(aws.Queue)
@aws.Queue(id: "audit-log")
pub service Log {
    fn send(entry: Entry)
}

@derive(aws.Lambda)
pub fn write(entry: Entry) -> str {
    "wrote ${entry.what}"
}

pub fn log() needs { aws.Infra } {
    consume(Log.queue(), write.lambda())
}
```

The infra code of the app calls `audit.log()`. Then any Lambda function of the app can use the log:

```blood
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders, audit.Log } {
```

`audit` can be a folder in the app, or a package that several apps use.
