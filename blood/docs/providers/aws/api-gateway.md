# API Gateway

Expose public and JWT-authenticated HTTP endpoints backed by AWS API Gateway v2 HTTP APIs and Lambda proxy integrations with Notation Deploy.

For project setup, AWS credentials, and IAM deploy permissions, see [AWS Overview](./overview.md).

Define a shared payload and reply struct, a Blood Lambda handler, and an HTTP API routing `POST /orders` to that function:

::code-group

```blood [shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct NewOrder {
    pub order_id: str
    pub quantity: u64
}

@derive(std.Json)
pub struct OrderAccepted {
    pub order_id: str
    pub accepted: bool
}

@derive(std.Json, notation.Error)
@notation.Error(status: 404)
pub struct UnknownItem {
    pub item: str
}

@derive(std.Json)
pub struct Price {
    pub item: str
    pub pence: u64
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

/// Creates an order from a JSON body.
@derive(notation.aws.Lambda)
pub fn create_order(order: orders.NewOrder) -> orders.OrderAccepted {
    orders.OrderAccepted {
        order_id: order.order_id.clone(),
        accepted: true,
    }
}

/// Returns the total price for a quantity of an item.
@derive(notation.aws.Lambda)
pub fn price(
    item: str,
    quantity: Option<u64>,
) -> orders.Price fails { orders.UnknownItem } {
    let each: u64 = match item {
        "tea" => 350,
        "cake" => 1200,
        _ => fail orders.UnknownItem { item: item.clone() },
    }
    orders.Price { item: item.clone(), pence: each * (quantity ?? 1) }
}
```

```blood [infra/api.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders")
    api.get("/prices/{item}", runtime.price.lambda())
    api.post("/orders", runtime.create_order.lambda())
}
```

::

Each `notation.aws.api(...)` call provisions an HTTP API (`ProtocolType: "HTTP"`) with an auto-deploying `$default` stage serving from the root URL. Connect routes with `get`, `post`, `put`, `patch`, or `delete`. You can reuse one `notation.aws.Function` handle across multiple routes, and Deploy shares a single `LambdaIntegration` and `LambdaPermission` per function per API.

Test the route locally with `sim`:

```sh [Terminal]
sim GET /prices/tea?quantity=2
```

## Read request parameters

A scalar parameter reads a matching path parameter first, then a query parameter. `Option<T>` allows the parameter to be absent. A struct parameter reads JSON from the request body. Use `@notation.aws.Lambda(...)` parameter attributes to select another source:

| Parameter | Source |
| :--- | :--- |
| `@notation.aws.Lambda(header: "X-Tenant") tenant: str` | HTTP request header |
| `@notation.aws.Lambda(cookie: "sid") session: str` | Request cookie |
| `@notation.aws.Lambda(body: true) count: u64` | Scalar JSON value in the body |
| `@notation.aws.Lambda(text: true) message: str` | Full UTF-8 request body |
| `@notation.aws.Lambda(bytes: true) content: Vec<u8>` | Raw request bytes, decoding base64 when flagged |
| `request: notation.Request` | Request fields and raw AWS event |

Path templates such as `/prices/{item}` bind `{item}` to the parameter named `item`. A final greedy segment such as `/files/{path+}` captures the remaining path, for example `photos/cat.png` from `/files/photos/cat.png`.

Deploy validates routes against handler signatures at plan time. It refuses a route whose path parameter is missing from the handler signature unless the handler takes `notation.Request`, and it refuses a `GET` route targeting a handler that expects a body. If decoding fails at runtime, the generated adapter returns `400` for `UnreadableEvent` or `UnreadableParameter` before calling your handler.

## Return HTTP responses

Handlers returning a JSON-serializable value respond with HTTP `200` and `content-type: application/json`. Return `notation.Response` to control the status code, headers, cookies, or binary encoding:

```blood [runtime/upload.blood]
namespace orders.runtime

@derive(notation.aws.Lambda)
pub fn upload(
    @notation.aws.Lambda(bytes: true) content: Vec<u8>,
    @notation.aws.Lambda(cookie: "sid") session: str,
) -> notation.Response {
    let reply = notation.Response.binary(content, status: 201)
    reply.headers.insert("location", "/files/latest")
    reply.cookies.push("sid=$session; HttpOnly")
    reply
}
```

Use `notation.Response.text(...)`, `notation.Response.json(...)`, or `notation.Response.binary(...)` for common content types, or construct `notation.Response { status: 204 }` for an empty response. Errors deriving `notation.Error` return their declared HTTP status code and JSON fields automatically.

## Configure CORS and stage settings

Pass `cors`, `stage`, and API metadata options directly to `notation.aws.api(...)`:

```blood [infra/api.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(
        id: "orders",
        description: .Some("Public orders API"),
        cors: .Some(notation.aws.Cors {
            allow_origins: .Some(["https://orders.example.org"]),
            allow_methods: .Some(["GET", "POST"]),
            allow_headers: .Some(["Content-Type", "Authorization"]),
            max_age: .Some(600),
        }),
        stage: notation.aws.StageOptions {
            defaults: .Some(notation.aws.RouteSettings {
                detailed_metrics_enabled: .Some(true),
            }),
        },
    )
}
```

When a deploy removes a field from `Cors`, API Gateway requires deleting the CORS configuration and applying the new one, which briefly answers preflight requests without CORS headers. API Gateway also refuses to remove a stage `description` or default throttling limits once set, so Deploy rejects plans that drop them; a throttling limit of `0` blocks all requests.

## Require a JWT

Derive `notation.aws.Claims` on a struct to decode verified JWT claims from `$request.header.Authorization`. Attach protected routes to the authorizer returned by `api.jwt_authorizer<C>(...)`, and keep public routes on `api`:

::code-group

```blood [shared/auth.blood]
namespace orders

@derive(notation.aws.Claims)
pub struct Customer {
    pub sub: str
    @notation.aws.Claims(name: "cognito:username")
    pub username: Option<str>
    @notation.aws.Claims(name: "cognito:groups")
    pub groups: Vec<str>
}

@derive(std.Json)
pub struct Profile {
    pub name: str
    pub is_member: bool
}
```

```blood [runtime/profile.blood]
namespace orders.runtime

/// Returns profile details for the authenticated caller.
@derive(notation.aws.Lambda)
pub fn profile(customer: orders.Customer) -> orders.Profile {
    orders.Profile {
        name: customer.username.clone() ?? "customer ${customer.sub}",
        is_member: customer.groups.contains("members"),
    }
}
```

```blood [infra/api.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders")
    api.get("/status", runtime.status.lambda())

    let customers = api.jwt_authorizer<Customer>(
        id: "customers",
        issuer: "https://auth.example.com/",
        audience: ["https://api.orders.example"],
    )
    customers.get("/profile", runtime.profile.lambda())
    customers.with_scopes(["orders:write"]).post("/orders", runtime.create_order.lambda())
}
```

::

API Gateway passes every JWT claim value as text. `@derive(notation.aws.Claims)` converts numbers, booleans, options, and space-delimited or bracketed `Vec<str>` claim lists automatically. Missing claim lists become empty vectors.

If a handler reads no claims, declare the authorizer as `api.jwt_authorizer<()>(...)`. Blood enforces at compile time that a function taking `orders.Customer` cannot be attached to an unguarded `api.get(...)` call, and Deploy enforces at plan time that the route's authorizer claims type matches the handler's claims parameter. When a route passes multiple scopes to `with_scopes`, a token carrying any one of those scopes qualifies.

Test a protected route locally with `sim`. The simulator supplies the configured issuer and first audience when omitted, checks `iss`, `aud`, `client_id`, `exp`, `nbf`, and `iat`, and returns `401` for invalid credentials or `403` for missing scopes or claims. It does not verify cryptographic token signatures:

```sh [Terminal]
sim GET /profile --claims '{"sub":"ann","cognito:groups":["members"]}'
```

## Read the API endpoint

Call `api.endpoint()` to obtain a deploy-time `notation.Output` for the deployed `ApiEndpoint` and bind it into another resource's environment:

```blood [infra/webhook.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders")
    let webhook = notation.aws.lambda(
        id: "webhook",
        code: .File("external/webhook.mjs"),
        env: [("ORDERS_API_URL", .Output(api.endpoint()))],
    )
}
```

## Conflicts and interrupted creates

Notation retries the API Gateway conflict for concurrent modifications. If the conflict persists, let other edits to the API finish. For a duplicate route, check the route key on that API. For a quota or a resource still in use, resolve the reported problem before retrying.

After an interrupted route or authorizer create, Notation looks through the API's routes or authorizers. If the API itself is gone, the child is gone too. If a later page is missing, Notation stops because it cannot tell whether the child exists.

## Reference

### API options

`notation.aws.api(options)` accepts `notation.aws.ApiOptions`:

| Option | Description |
| :--- | :--- |
| `id` | Required logical API identifier |
| `cors` | Optional `notation.aws.Cors` configuration for cross-origin requests |
| `description` | Optional API description string |
| `disable_execute_api_endpoint` | Optional flag disabling the default execute-api endpoint |
| `version` | Optional API version string |
| `tags` | Optional map of AWS resource tags |
| `stage` | Optional `notation.aws.StageOptions` for the `$default` stage |

`id` must be 1 to 64 ASCII letters, digits, hyphens, or underscores; changing it replaces the API. `notation.aws.api(...)` always configures `ProtocolType: "HTTP"` and an auto-deploying `$default` stage.

### CORS options

`notation.aws.Cors` maps to API Gateway `CorsConfiguration`:

| Field | Description |
| :--- | :--- |
| `allow_origins` | Allowed origin URLs |
| `allow_headers` | Allowed request header names |
| `allow_methods` | Allowed HTTP methods |
| `allow_credentials` | Permits cookies and authorization headers on cross-origin calls |
| `expose_headers` | Response headers readable by browser code |
| `max_age` | Preflight cache duration in seconds |

### Stage options

`notation.aws.StageOptions` configures the auto-deploying `$default` stage:

| Field | Description |
| :--- | :--- |
| `description` | Stage description string |
| `tags` | Map of stage resource tags |
| `variables` | Map of API Gateway stage variables |
| `access_logs` | `notation.aws.AccessLogSettings` with `destination_arn` and `format` |
| `defaults` | Default `notation.aws.RouteSettings` applied to all routes |
| `routes` | Per-route `notation.aws.RouteSettings` keyed by route key |

`notation.aws.RouteSettings` accepts `detailed_metrics_enabled`, `throttling_burst_limit`, and `throttling_rate_limit`.

### API and authorizer methods

`notation.aws.Api` and `notation.aws.Authorizer<C>` expose these methods:

| Method | Description |
| :--- | :--- |
| `api.endpoint()` | Returns `notation.Output` for `ApiEndpoint` |
| `api.get(path, fn)` | Adds an unguarded `GET` route |
| `api.post(path, fn)` | Adds an unguarded `POST` route |
| `api.put(path, fn)` | Adds an unguarded `PUT` route |
| `api.patch(path, fn)` | Adds an unguarded `PATCH` route |
| `api.delete(path, fn)` | Adds an unguarded `DELETE` route |
| `api.jwt_authorizer<C>(options)` | Creates a JWT authorizer validating `$request.header.Authorization` |
| `authorizer.with_scopes(scopes)` | Returns an authorizer requiring at least one listed scope |
| `authorizer.get(path, fn)` | Adds a JWT-protected `GET` route |
| `authorizer.post(path, fn)` | Adds a JWT-protected `POST` route |
| `authorizer.put(path, fn)` | Adds a JWT-protected `PUT` route |
| `authorizer.patch(path, fn)` | Adds a JWT-protected `PATCH` route |
| `authorizer.delete(path, fn)` | Adds a JWT-protected `DELETE` route |

`api.get` through `api.delete` accept `notation.aws.Function<E>` with no claims parameter. `authorizer.get` through `authorizer.delete` accept any `notation.aws.Function<E, D>` and check claims compatibility during planning.

### JWT authorizer options

`notation.aws.JwtOptions` configures `api.jwt_authorizer<C>(...)`:

| Option | Description |
| :--- | :--- |
| `id` | Logical authorizer ID unique within the API |
| `issuer` | OIDC or JWT issuer URL matching the `iss` claim |
| `audience` | Non-empty list of allowed `aud` or `client_id` values |

`issuer` must start with `"https://"`. Changing `id` replaces the authorizer.

### Claims derive

`@derive(notation.aws.Claims)` generates `claims_type()`, `from_token()`, and an `notation.aws.Lambda` marker impl for a struct:

| Supported field type | Behavior |
| :--- | :--- |
| Text | Reads `str` claim text directly |
| Numbers and booleans | Parses stringified claims into the target numeric or `bool` type |
| Optional scalars | Allows missing scalar claims with `Option<T>` |
| String lists | Splits bracketed or space-delimited `Vec<str>` claims and returns empty when absent |

Use `@notation.aws.Claims(name: "claim-name")` on a field when the token claim name differs from the Blood field name.

### Request and response types

`notation.Request`, `notation.Response`, and `notation.BadRequest` carry HTTP v2 proxy payloads:

| Field or variant | Description |
| :--- | :--- |
| `request.path` | Map of path parameter values |
| `request.query` | Map of query parameter values |
| `request.headers` | Lowercased request header map |
| `request.claims` | Verified JWT claim strings |
| `request.method` | HTTP method name |
| `request.raw_path` | Raw request path |
| `request.raw_query` | Raw query string |
| `request.cookies` | Raw cookie strings from API Gateway |
| `request.body` | Raw payload string |
| `request.is_base64_encoded` | Indicates whether `body` is base64-encoded |
| `request.event` | Original AWS event JSON |
| `request.cookie(name)` | Looks up a named cookie across `cookies` and `cookie` header |
| `request.text()` | Returns UTF-8 body text or fails with `BadRequest` |
| `request.bytes()` | Returns decoded body bytes or fails with `BadRequest` |
| `BadRequest.UnreadableEvent` | Returns HTTP `400` when the body cannot decode |
| `BadRequest.UnreadableParameter` | Returns HTTP `400` when a parameter is missing or malformed |
| `BadRequest.UnreadableClaim` | Returns HTTP `403` when a claim is missing or malformed |

`notation.ResponseOptions` accepts `status`, `content_type`, `headers`, and `cookies`, defaulting `status` to `200`.
