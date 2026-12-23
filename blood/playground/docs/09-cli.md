# CLI

Run the CLI in the folder that has `package.blood`.

| Command | What it does |
|---|---|
| `notation plan` | Shows what deploy will change |
| `notation deploy` | Creates, updates and deletes resources to match the code |
| `notation destroy` | Deletes every resource in the stage |

`--stage prod` uses another stage. `notation plan --json` prints the plan as JSON.

## Plan

`plan` compares the code with what is deployed. Say that the shop is deployed, and you make both of its queues FIFO:

```blood
let failed = aws.queue<Order>(.{ id: "failed-orders", fifo: .Some(true) })
let orders = aws.queue<Order>(.{
    id: "orders",
    fifo: .Some(true),
    visibility_timeout: .Some(60),
    dead_letter: .Some(failed.after(3)),
})
```

```text
$ notation plan
Planning shop:dev

+/- replace aws/sqs/Queue sqs-queue:failed-orders (create, then delete)
    FifoQueue forces replacement
+/- replace aws/sqs/Queue sqs-queue:orders (create, then delete)
    FifoQueue forces replacement
~ update aws/lambda/LambdaRolePolicy lambda:checkout:role-policy
~ update aws/lambda/LambdaRolePolicy lambda:ship:role-policy
~ update aws/lambda/LambdaFunction lambda:checkout
-/+ replace aws/lambda/LambdaEventSourceMapping sqs-mapping:orders:ship (delete, then create)
    EventSourceArn unknown, may force replacement

Plan: 0 to create, 3 to update, 3 to replace, 0 to recreate, 0 to delete, 19 unchanged.
```

SQS can't turn an existing queue into a FIFO queue, so both queues are replaced. The other resources refer to the ARN or the URL of `orders`, and the new queue has new ones.

| Symbol | Meaning |
|---|---|
| `+` | Creates the resource |
| `~` | Updates it |
| `+/-` | Creates its replacement, then deletes it |
| `-/+` | Deletes it, then creates its replacement |
| `-` | Deletes it, because it is no longer in the code |

[The playground](/) draws the same plan.

## Deploy

The engine that will make cloud calls isn't built. `deploy` and `destroy` run a fake one, which says that every operation succeeded and saves the result in `.notation/fake`.
