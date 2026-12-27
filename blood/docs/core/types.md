# Types

A request crosses several boundaries. An HTTP client sends bytes, the handler uses Blood values, and the queue carries a JSON document. The shop uses one type wherever it means the same order.

## Read the request

The API declares `GET /prices/{item}`. The path supplies `item`. The query can supply `quantity`.

```blood [price.blood]
@derive(aws.Lambda)
pub fn price(
    item: str,
    quantity: Option<u64>,
) -> shop.Price fails { shop.UnknownItem } {
    let each: u64 = match item {
        "tea" => 350,
        "cake" => 1200,
        "piano" => 90000,
        _ => fail shop.UnknownItem { item: item.clone() },
    }
    shop.Price { item: item.clone(), pence: each * (quantity ?? 1) }
}
```

Try the route with two packets of tea.

```sh [Terminal]
sim GET '/prices/tea?quantity=2'
```

The response contains `{"item":"tea","pence":700}`. Leave out `quantity` for one packet. Give it a non-numeric value and the adapter returns 400 before calling `price`.

## Use a JSON body

A structured argument to `checkout` comes from the JSON body. The type also describes the message sent to shipping.

```blood [schema.blood]
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}

@derive(std.Json)
pub struct Receipt {
    pub item: str
    pub status: str
}
```

The checkout handler returns a `Receipt`. An adapter encodes the value once as the JSON response. To choose the HTTP status, headers or binary body yourself, return [`notation.Response`](../providers/aws/lambda.md).

## Keep a wire format

The starter reads JSON that uses `userId`. Keep Blood field names in snake case and name the JSON convention on the struct.

```blood [todos.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Todo {
    pub id: u64
    pub user_id: u64
    pub title: str
    pub completed: bool
}
```

Changing a field in a queued message affects consumers that may run after deployment. Test the new decoder with values written by the previous version.

## Return an error

Only an error with an explicit HTTP status exposes its fields to the caller.

```blood [errors.blood]
@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct SoldOut {
    pub item: str
}
```

Checkout declares `fails { shop.SoldOut }`. Ordering cake returns a 409 with the name of the error and the item. An unannotated failure returns a generic 500 over HTTP. Keep private details out of public error types.

See [Type system](../reference/type-system.md) for headers, cookies, raw requests and bodies.
