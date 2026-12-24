# Permissions

The `needs` row of a function is its permissions:

```blood
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } {
```

Blood checks the row. If `checkout` calls `shop.Orders.send` without `shop.Orders` in the row, it doesn't compile.

For a Lambda function, the row also becomes its IAM policy. `shop.Orders` adds this statement, and `notation plan --json` shows it:

```json
{ "Effect": "Allow", "Action": ["sqs:SendMessage"], "Resource": "<the ARN of Orders>" }
```

In TypeScript you write the statement yourself, as `policy: () => [orders.grant(["SendMessage"])]`.

A Worker has no such policy. Its KV binding always allows reads and writes, so for a [read-only service](/docs/stores) only the compiler checks the row.

A row doesn't include smaller services. If a function that needs `shop.ViewCounts` calls a function that needs `shop.ViewCounts.Read`, its row lists both:

```blood
needs { shop.ViewCounts, shop.ViewCounts.Read }
```

## Infra code can't touch data

Infra code can declare a queue, but it can't send to it. `infra` doesn't need `shop.Orders`, so this doesn't compile:

```blood
pub fn infra() needs { aws.Infra } {
    Orders.queue()
    Orders.send(order)
}
```

```text
rejected service_wiring: this call needs `shop.Orders`,
which the enclosing definition does not hold
```

## Functions can't declare infrastructure

A function that calls `Orders.queue()` doesn't compile either, because it would need `aws.Infra`. A function can only need the app's own services.
