# Queues

`aws.queue` declares an SQS queue. The type says what its messages are:

```blood
let orders = aws.queue<Order>(.{ id: "orders", visibility_timeout: .Some(60) })
```

## Send

A function that takes the queue can send to it. It needs `aws.Queue.Send`:

```blood
orders.send(order)
```

## Receive

`subscribe` calls a Lambda function with each message:

```blood
orders.subscribe(runtime.ship.lambda(.{}))
```

The last parameter of `ship` must be an `Order`, because `orders` is a `Queue<Order>`. Otherwise the infra code doesn't compile.

## Dead letters

A message that keeps failing can move to another queue. Here it moves to `failed` after it has been received 3 times:

```blood
let failed = aws.queue<Order>(.{ id: "failed-orders" })
let orders = aws.queue<Order>(.{
    id: "orders",
    dead_letter: .Some(failed.after(3)),
})
```
