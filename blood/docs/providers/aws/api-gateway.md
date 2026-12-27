# API Gateway

Declare an HTTP API and connect each route to a [Lambda](./lambda.md). These are the two routes in the shop.

```blood [infra/shop.blood]
let api = aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

The API has an automatically deployed `$default` stage. Use `get`, `post`, `put`, `patch` or `delete`. You can pass one function handle to several routes.

## Read the request

```blood [runtime/price.blood]
namespace shop.runtime

/// Returns what a number of the item costs.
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

`sim GET '/prices/tea?quantity=2'` returns `{"item":"tea","pence":700}`. Omit `quantity` to get one item. Send `quantity=lots` and the adapter answers 400 before it calls the handler.

A scalar reads a matching path parameter first, then a query parameter. `Option<T>` permits a missing value. An object such as `shop.Order` reads JSON from the body. Use the parameter attributes below to choose another source.

| Parameter | Source |
| --- | --- |
| `@aws.Lambda(header: "X-Tenant") tenant: str` | Header |
| `@aws.Lambda(cookie: "sid") session: str` | Cookie |
| `@aws.Lambda(body: true) count: u64` | JSON number in the body |
| `@aws.Lambda(text: true) message: str` | UTF-8 body |
| `@aws.Lambda(bytes: true) content: Vec<u8>` | Bytes, including base64-decoded bodies |
| `request: notation.Request` | Request fields and the original event |

A route can read one typed body. [Plan](../../cli/plan.md) checks for path names the handler cannot read and rejects a GET handler that expects a body. A final `{path+}` captures the rest of the path. For example, `/files/{path+}` captures `photos/cat.png` in `/files/photos/cat.png`.

## Return a response

Use `notation.Response.text`, `.json` or `.binary` to set the body and content type. For an empty response use `notation.Response { status: 204 }`.

```blood [runtime/upload.blood]
@derive(aws.Lambda)
pub fn upload(
    @aws.Lambda(bytes: true) content: Vec<u8>,
    @aws.Lambda(cookie: "sid") session: str,
) -> notation.Response {
    let reply = notation.Response.binary(content, status: 201)
    reply.headers.insert("location", "/files/latest")
    reply.cookies.push("sid=$session; HttpOnly")
    reply
}
```

## Cross-origin requests

Set CORS on the API. This configuration permits the shop frontend to send GET and POST requests with a Content-Type header. It also enables detailed stage metrics.

```blood [infra/shop.blood]
let api = aws.api(
    id: "shop",
    cors: .Some(aws.Cors {
        allow_origins: .Some(["https://shop.example.org"]),
        allow_methods: .Some(["GET", "POST"]),
        allow_headers: .Some(["Content-Type"]),
        max_age: .Some(600),
    }),
    stage: aws.StageOptions {
        defaults: .Some(aws.RouteSettings { detailed_metrics_enabled: .Some(true) }),
    },
)
```

`allow_credentials` controls credentialed requests. `expose_headers` lists response headers that the browser can read. Set `stage` to configure access logs, variables, tags and route settings. API Gateway lets you change a default throttling limit or a stage description once set, but it will not clear it. A limit of zero blocks all requests.

## Require a token

The orders app declares the claims it reads. The first route is public, the second requires the configured issuer and audience, and the third also requires a scope.

::code-group

```blood [shared/schema.blood]
@derive(aws.Claims)
pub struct Customer {
    pub sub: str
    @aws.Claims(name: "cognito:username")
    pub username: Option<str>
    @aws.Claims(name: "cognito:groups")
    pub groups: Vec<str>
}
```

```blood [infra/routes.blood]
namespace orders

priv fn routes() needs { aws.Infra } {
    let api = aws.api(id: "orders")
    api.get("/status", runtime.status.lambda())

    let customers = api.jwt_authorizer<Customer>(
        id: "customers",
        issuer: "https://orders.eu.auth0.com/",
        audience: ["https://api.orders.example"],
    )
    customers.get("/profile", runtime.profile.lambda())
    customers.with_scopes(["orders:write"]).post("/orders", runtime.place.lambda())
}
```

```blood [runtime/api.blood]
/// Returns who the token is for.
@derive(aws.Lambda)
pub fn profile(customer: orders.Customer) -> orders.Profile {
    orders.Profile {
        name: customer.username.clone() ?? "customer ${customer.sub}",
        is_member: customer.groups.contains("members"),
    }
}
```

::

A function that takes `orders.Customer` must be attached through the matching authorizer. Blood rejects a call to `api.get` with that function. When a route has several scopes, a token with any one of them qualifies.

Try `sim GET /profile --claims '{"sub":"ann","cognito:groups":["members"]}'`. The simulator supplies the configured issuer and first audience when omitted. It checks supplied `iss`, `aud`, `client_id`, `exp`, `nbf` and `iat` claims. Missing or invalid credentials give 401. Missing scopes give 403. Only [test claims](../../cli/sim.md) supply the identity. The simulator cannot verify a real token's signature.
