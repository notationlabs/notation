# Permissions

The `needs` row of a function is its permissions:

```blood
) -> Receipt needs { aws.Queue.Send } {
```

Blood checks the row. If `checkout` calls `orders.send` without `aws.Queue.Send`, it doesn't compile.

For a Lambda function, the row also becomes its IAM policy. `aws.Queue.Send` adds this statement for the queue that `checkout` takes, and `notation plan --json` shows it:

```json
{ "Effect": "Allow", "Action": ["sqs:SendMessage"], "Resource": "<the queue's ARN>" }
```

In TypeScript you write the statement yourself, as `policy: () => [orders.grant(["SendMessage"])]`.

A Worker's KV binding always allows reads and writes, so for a Worker only the compiler checks the row.

## Infra code can't touch data

Infra code and functions both use the value `orders`. Infra code needs `notation.Infra`, and it doesn't have `aws.Queue.Send`. So this doesn't compile:

```blood
pub fn infra() needs { notation.Infra } {
    let orders = aws.queue<Order>(.{ id: "orders" })
    orders.send(order)
}
```

```text
rejected service_wiring: this call needs `aws.Queue.Send`,
which the enclosing definition does not hold
```
