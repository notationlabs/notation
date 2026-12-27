# Physical names

The shop refers to its queue as `orders`. The plan uses `sqs-queue:orders`. In the AWS console the queue has a longer name, such as `shop--dev--orders-51f902ab`.

| Name | Chosen by | Used for |
| --- | --- | --- |
| `orders` | Your declaration | Connecting the components of the app |
| `sqs-queue:orders` | The SQS declaration | Finding a record in the deployment |
| `shop--dev--orders-51f902ab` | The engine during create | Finding the actual queue in AWS |

## Why add a suffix?

When you replace a queue, two queues can exist for part of the deploy. A fresh name lets Notation create the new queue, update the producer and consumer, then delete the old one. A failed cleanup leaves the older instance in state for a later attempt.

Notation records the physical name before calling the provider. If the process stops before it records the result, the next deploy can ask the provider about that same name. Deleting the record would lose that connection.

## Refer to the resource

Avoid reconstructing a name in application code. For SQS, declare the service in the handler's `needs` row and let the app supply the current URL. For a Worker, its handle exposes the name as an output.

```blood [infra/workers.blood]
let api = cloudflare.worker("api", .File("api.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
)
let name = api.script_name()
```

`name` is a reference. Pass it to a binding using `.Output(name)`. If the name changes, the deployment can update the binding.

The [naming reference](../reference/physical-names.md) covers length limits, FIFO queues and explicit names.
