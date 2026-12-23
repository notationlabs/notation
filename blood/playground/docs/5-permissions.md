# Permissions

The `needs` row of a function is its permissions:

```blood
) -> Receipt needs { aws.Queue.Send, cloudflare.Kv.Write } {
```

Blood checks the row. If `checkout` calls `orders.send` without `aws.Queue.Send`, it doesn't compile. `notation plan` lists the row for each function, so a deploy can grant exactly those permissions.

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
