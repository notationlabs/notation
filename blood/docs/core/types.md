# Types

Notation Deploy carries Blood types across HTTP requests, queue messages, KV documents, and error responses. Mismatched event shapes, missing service layers, and bad parameter types fail compilation or return HTTP `400` before your handler runs.

## Single source of truth

Define each payload struct once in `shared/` with `@derive(std.Json)`, then reuse that type across your queue service, producer handler, consumer handler, and route wiring:

::code-group

```blood [shared/schema.blood]
namespace shop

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

```blood [shared/services.blood]
namespace shop

@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

```blood [runtime/checkout.blood]
namespace shop.runtime

@derive(notation.aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } fails { shop.SoldOut } {
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

```blood [infra/shop.blood]
let orders = Orders.queue()
consume(orders, runtime.ship.lambda())
```

::

Because `Orders.queue()` returns `notation.aws.QueueNode<Order>`, passing a handler that expects any type other than `Order` fails type checking immediately.

## Request parameters

For scalar parameters – `str`, numbers, `bool`, and `Option` wrappers around them – the generated `<fn>.handle` adapter reads values from path parameters first, then query parameters. Structured JSON structs decode from the request body.

```blood [runtime/price.blood]
namespace shop.runtime

@derive(notation.aws.Lambda)
pub fn price(
    item: str,
    quantity: Option<u64>,
) -> shop.Price fails { shop.UnknownItem } {
    let each: u64 = match item {
        "tea" => 350,
        "cake" => 1200,
        _ => fail shop.UnknownItem { item: item.clone() },
    }
    shop.Price { item: item.clone(), pence: each * (quantity ?? 1) }
}
```

Invoke the route with a query string in the simulator:

```sh [Terminal]
sim GET '/prices/tea?quantity=2'
```

The response returns `{"item":"tea","pence":700}`. Omitting `quantity` defaults to `1`. Passing a non-numeric `quantity` returns HTTP `400` before `price` runs.

Use parameter attributes or `notation.Request` to select other input sources explicitly:

| Input source | Description |
| :--- | :--- |
| `header` | Reads a scalar parameter from the named HTTP header |
| `cookie` | Reads a scalar parameter from the named cookie |
| `body` | Decodes a scalar parameter from the JSON request body |
| `text` | Passes the raw UTF-8 request body as `str` |
| `bytes` | Passes the raw decoded request body as `Vec<u8>` |
| `notation.Request` | Receives the full request metadata, headers, path, query, and body |

Parameter attributes take the derive name of the handler, such as `@notation.aws.Lambda(header: "X-Tenant")` or `@notation.cloudflare.Worker(text: true)`. A handler may accept at most one body parameter and one `notation.Request`.

## Wire formats

Keep Blood field names in snake case and declare wire-format conventions directly on the struct:

```blood [shared/todos.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Todo {
    pub id: u64
    pub user_id: u64
    pub title: str
    pub completed: bool
}
```

Changing fields in a queued message or KV document affects consumers reading data written by earlier deployments. Test decoders against existing stored payloads before deploying breaking schema changes.

## Combining deploy outputs

Cloud endpoints, queue URLs, and ARNs do not exist until deployment, so Deploy models them as `notation.Output` values instead of plain strings. Use `notation.all` and `.map` to compute derived values once the inputs resolve:

```blood [infra/summary.blood]
let details = notation.all([orders.url(), orders.arn()])
let summary = details.map { fields: Vec<str> => "${fields[0]}|${fields[1]}" }
let checkout = runtime.checkout.lambda_with(
    env: [("QUEUE_SUMMARY", .Derived(summary))],
)
```

For a single output, call `.map` directly on the `notation.Output` value. Derived callbacks must return plain data without nested resource references.

## Responses and errors

Return any `std.Json` struct from a handler to reply with HTTP `200` and `application/json`. Return `notation.Response` when you need custom status codes, headers, cookies, or binary payloads:

```blood [runtime/download.blood]
@derive(notation.aws.Lambda)
pub fn health() -> notation.Response {
    notation.Response.text("ok", .{ status: 200 })
}
```

`notation.Response` provides `Response.text`, `Response.json`, and `Response.binary`.

### Typed HTTP errors

Derive `std.Json` and `notation.Error` on errors listed in a handler's `fails` clause. Adding `@notation.Error(status: ...)` exposes the error's name and fields in the HTTP response body with that status code:

```blood [shared/errors.blood]
@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct SoldOut {
    pub item: str
}

@derive(std.Json, notation.Error)
pub struct TooHeavy {
    pub item: str
}
```

Failing with `SoldOut { item: "cake" }` returns HTTP `409` with `{"error":"SoldOut","item":"cake"}`. Failing with an unannotated error such as `TooHeavy` returns HTTP `500` with `{"message":"Internal Server Error"}` so internal details stay hidden from callers. Status values must be between `400` and `599`.

### Validating KV JSON in Workers

When reading JSON from a Cloudflare KV binding directly through `notation.cloudflare.Env`, call `notation.cloudflare.read_kv_json` to decode stored values into a Blood type:

```blood [runtime/flags.blood]
@derive(std.Json)
pub struct OrderFlags {
    pub express_checkout: bool
}

@derive(notation.cloudflare.Worker)
pub fn flags() -> bool needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding, notation.cloudflare.KvJsonError } {
    let loaded = notation.cloudflare.read_kv_json<OrderFlags>("CONFIG", "order-flags")?
    match loaded {
        .Some(value) => value.express_checkout,
        .None => false,
    }
}
```

A missing key returns `.None`. A key containing invalid JSON or a mismatched shape fails with `notation.cloudflare.KvJsonError`.
