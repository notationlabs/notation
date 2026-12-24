# :sqs: Queues

An SQS queue is a service with the operation `send`. The type of its parameter, a struct or an enum, is the type of the messages:

```blood
@derive(aws.Queue)
pub service Orders {
    fn send(order: Order)
}
```

Infra code declares the queue with `queue`, or with `queue_with` to set options:

```blood
let orders = Orders.queue_with(.{ visibility_timeout: .Some(60) })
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

`ship` must take only an `Order`, because the messages are orders. Otherwise the infra code doesn't compile.

If `ship` fails, the message goes back to the queue. Lambda sends several messages at once, and only those that failed go back.

## Dead letters

A message that keeps failing can move to another queue. Here it moves to `failed` after it has been received 3 times:

```blood
let failed = FailedOrders.queue()
let orders = Orders.queue_with(.{ dead_letter: .Some(failed.after(3)) })
```
