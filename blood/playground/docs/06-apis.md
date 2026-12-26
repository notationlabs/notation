# :api-gateway: APIs

`aws.api` declares an HTTP API in API Gateway. Each route sends requests to a Lambda function:

```blood
let api = aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

The methods are `get`, `post`, `put`, `patch` and `delete`. A function can have several routes, in the same API or in different ones.

## Cross-origin requests

If the shop runs at a different origin, give the API the origins and methods that a browser may use.

```blood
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

`stage` sets the default stage's access logs, variables, tags and settings for individual routes. Once you set a stage description or a default throttling limit, API Gateway lets you change it but won't remove it. A limit of zero blocks every request.

## Parameters

The parameters of a function are the parts of the request that it uses. `price` uses the `{item}` in the path, and a quantity from the query string:

```blood
@derive(aws.Lambda)
pub fn price(
    item: str,
    quantity: Option<u64>,
) -> shop.Price fails { shop.UnknownItem } {
```

```text
$ sim GET '/prices/tea?quantity=2'
price GET /prices/tea?quantity=2
  return 200 {"item":"tea","pence":700}
```

The type of a parameter decides where it comes from:

| Parameter | Comes from |
|---|---|
| Text, a number or a `bool` | The `{name}` in the path. If the path doesn't have it, the query string |
| The same, with `header: "X-Tenant"` or `cookie: "sid"` | A header or cookie |
| The same, with `body: true` | The body, as JSON |
| `str` with `text: true` | The body, as UTF-8 |
| `Vec<u8>` with `bytes: true` | The original bytes, even if API Gateway sent base64 |
| `notation.Request` | The whole request |
| Any other type, such as a struct | The body, as JSON |

A function can mix them, but it has only one body:

```blood
@derive(aws.Lambda)
pub fn replace_order(
    id: str,
    @aws.Lambda(header: "X-Tenant") tenant: str,
    order: shop.Order,
) -> shop.Receipt
```

On a Worker, the attribute is `@cloudflare.Worker(header: "X-Tenant")`.

The whole request can accompany the typed parameters. It has `method`, `raw_path`, `raw_query`, maps for the path parameters, query and headers, and the original `event`. On a Worker, `event` holds the URL, method, headers and Cloudflare metadata. Use `request.cookie("sid")`, `request.text()?` and `request.bytes()?` to read the cookie and the decoded body.

## Responses

Return a `notation.Response` to choose the status, headers, cookies and body. Use `.text`, `.binary` or `.json` to set the content type, or leave the body empty with `notation.Response { status: 204 }`.

```blood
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

## Missing and wrong values

If a parameter can be missing, make it an `Option`. This uses 1 without a quantity:

```blood
quantity ?? 1
```

If another parameter is missing, or a value has the wrong type, the function doesn't run. The caller gets a 400:

```text
$ sim GET '/prices/tea?quantity=lots'
price GET /prices/tea?quantity=lots
  fail   UnreadableParameter {"name":"quantity"}
  return 400 {"error":"UnreadableParameter","name":"quantity"}
```

## Mistakes in a route

The path is in infra code and the parameters are in the function, so `notation plan` compares them:

```text
the route GET /prices/{id} has {id}, but shop.runtime.price has no parameter called id
```

It also stops if a `get` route calls a function that takes a body.

## The rest of a path

A name that ends in `+` matches the rest of the path. For a request to `/files/photos/cat.png`, `path` is `photos/cat.png`:

```blood
api.get("/files/{path+}", runtime.file.lambda())
```

If several routes match a request, API Gateway uses the most specific one.

## Tokens

An authorizer checks the token of a request before the function runs. This one accepts the tokens that `issuer` makes for `audience`:

```blood
let customers = api.jwt_authorizer<Customer>(
    id: "customers",
    issuer: "https://orders.eu.auth0.com/",
    audience: ["https://api.orders.example"],
)
customers.get("/profile", runtime.profile.lambda())
```

`Customer` is a struct with the claims that the app uses:

```blood
@derive(aws.Claims)
pub struct Customer {
    pub sub: str
    @aws.Claims(name: "cognito:username")
    pub username: Option<str>
}
```

A function that takes a `Customer` gets the claims of the token:

```blood
@derive(aws.Lambda)
pub fn profile(customer: orders.Customer) -> orders.Profile
```

Such a function can't be called without a token. `api.get("/profile", runtime.profile.lambda())` doesn't compile, because `api` has no authorizer.

`with_scopes` also needs the token to have one of the scopes:

```blood
customers.with_scopes(["orders:write"]).post("/orders", runtime.place.lambda())
```
