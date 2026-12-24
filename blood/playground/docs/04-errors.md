# Errors

A function lists the errors that it can fail with in its `fails` row:

```blood
@derive(aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } fails { shop.SoldOut } {
    if order.item == "cake" {
        fail shop.SoldOut { item: order.item.clone() }
    }
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

Blood checks the row. If `checkout` fails with an error that isn't in it, it doesn't compile.

An error is a struct or an enum that derives `notation.Error`:

```blood
@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct SoldOut {
    pub item: str
}
```

What an error does depends on what called the function.

## From an API

The status goes in the HTTP response, and the body has the error's name and fields:

```text
$ sim POST /orders '{"id":"2","item":"cake"}'
checkout POST /orders {"id":"2","item":"cake"}
  fail   SoldOut {"item":"cake"}
  return 409 {"error":"SoldOut","item":"cake"}
```

An error without a status is private. The caller gets a 500, and doesn't see the name or the fields:

```blood
@derive(std.Json, notation.Error)
pub struct TooHeavy {
    pub item: str
}
```

If the body isn't an `Order`, `checkout` doesn't run, and the caller gets a 400. The same happens if a [parameter](/docs/apis) is missing or has the wrong type.

A Worker answers in the same way.

## From a queue

A message that fails goes back to the queue, and the function gets it again later. If the queue has a [dead-letter queue](/docs/queues), the message moves there after it has been received too many times:

```text
ship {"id":"3","item":"piano"}
  fail   TooHeavy {"item":"piano"}
  move   sqs-queue:orders-failed {"id":"3","item":"piano"}
```

Queues don't use the status.

A function that fails doesn't undo what it did before. If it sends a message and then fails, it sends the message again on the next try.

## Several errors

An enum can have a status for each error. A status on the enum is for the variants that don't have their own:

```blood
@derive(std.Json, notation.Error)
@notation.Error(status: 400)
pub enum BadOrder {
    NoItem
    @notation.Error(status: 422)
    TooLong { item: str, most: u64 }
}
```

A row can also list several types, as `fails { shop.BadOrder, shop.SoldOut }`.
