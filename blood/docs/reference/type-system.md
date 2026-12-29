# Type System

Notation Deploy validates runtime request boundaries, queue payloads, RPC arguments, error responses, and infrastructure parameters with Blood's `std.Json` trait, `@derive` macros, and `notation.check`.

## Request and parameter types

Every derived handler receives a `notation.Request` populated by its Lambda or Worker adapter:

```blood [blood/packages/notation/request.blood]
@derive(std.Json, Eq)
pub struct Request {
    pub path: Map<str, str> = Map.new()
    pub query: Map<str, str> = Map.new()
    pub headers: Map<str, str> = Map.new()
    pub claims: Map<str, str> = Map.new()
    pub method: str = ""
    pub raw_path: str = ""
    pub raw_query: str = ""
    pub cookies: Vec<str> = []
    pub body: str = ""
    pub is_base64_encoded: bool = false
    pub event: std.json.Value = .Null
}
```

`headers` keys are lowercased. `Request.cookie(name)` searches `cookies` and the `cookie` header. `Request.bytes()` and `Request.text()` decode base64 payloads when `is_base64_encoded` is `true` and fail with `BadRequest.UnreadableEvent` on invalid encoding or UTF-8.

Parameter attributes control where `<fn>.handle` extracts each argument:

```blood [blood/packages/notation/request.blood]
pub struct ParamAttrs {
    pub header: str = ""
    pub cookie: str = ""
    pub body: bool = false
    pub text: bool = false
    pub bytes: bool = false
}
```

| Parameter form | Extraction source |
| :--- | :--- |
| Plain parameter | Path parameter if present, otherwise query parameter |
| Optional plain parameter | Same lookup, decoding absence as `.None` |
| Header attribute | Case-insensitive header lookup |
| Cookie attribute | Named cookie lookup |
| Body type or attribute | JSON-decoded request body |
| Text attribute | Full body as UTF-8 string |
| Bytes attribute | Full body as `Vec<u8>` |
| Raw request | Whole `notation.Request` without argument reduction |
| Claims type | Verified token claims via the deriver's claims reader |

`derive_function` enforces strict parameter constraints at compile time:

- **One attribute per parameter** – Choose at most one of `header`, `cookie`, `body`, `text`, or `bytes`.
- **Plain headers and cookies** – `header` and `cookie` apply only to plain types (`str`, `bool`, numeric scalars, or `Option` of those).
- **Single body** – A function accepts at most one body parameter, and a body cannot be `Option<T>`.
- **Single raw request** – A function accepts at most one `notation.Request` with no attributes.
- **Single claims parameter** – A function accepts at most one claims parameter with no attributes.

### Plain type decoding

Generated `<fn>.handle` functions call `read_param`, `read_body`, and `read_plain`:

```blood [blood/packages/notation/request.blood]
pub fn read_body<T: std.Json>(request: Request) -> T fails { BadRequest }
pub fn read_param<T: std.Json>(
    request: Request,
    name: str,
    header: str,
    cookie: str,
    quoted: bool,
) -> T fails { BadRequest }
pub fn read_plain<T: std.Json>(raw: Option<str>, quoted: bool) -> Option<T>
```

`plain_type` classifies each parameter type:

| Blood type | JSON decoding mode |
| :--- | :--- |
| String | Quoted as a JSON string |
| Boolean | Parsed unquoted as JSON |
| Numeric scalar | Parsed unquoted as JSON |
| Optional string | Quoted when present, `null` when absent |
| Optional boolean or scalar | Unquoted when present, `null` when absent |
| Struct, enum, or collection | Treated as request body |

In `read_plain`, a missing parameter passes `"null"` to `std.json.decode<T>`. When `raw` is `.Some("null")` and `quoted` is `false`, `read_plain` returns `.None`, so the literal query string `null` fails decoding as a number or boolean.

## Worker RPC and tail signatures

Worker and Durable Object methods apply specialized signature rules:

- **`notation.cloudflare.Rpc`** – Reads positional JSON arguments through `notation.cloudflare.read_argument`, accepts any `std.Json` argument and return type (or `()`), and refuses returning `notation.Response`.
- **`notation.cloudflare.Tail`** – Requires exactly one `Vec<...>` parameter and a unit `()` return type.

Mismatched RPC argument counts or JSON decoding errors fail the call before executing the method body.

## Messages and JSON conventions

Structured payloads, queue messages, EventBridge details, and results implement `std.Json` via `@derive(std.Json)`. Field names emitted by `std.Json` define the wire contract. Use `@std.Json(rename_all: "camelCase")`, `@std.Json(rename: "...")`, and `@std.Json(omit_empty)` when cloud payloads or TypeScript peers expect different field casing or omitted optional properties.

For equality across JSON values produced by Blood and TypeScript, `notation.same(a, b)` treats matching integer and floating-point numbers as equal inside JavaScript's safe range (`-9007199254740992.0` to `9007199254740992.0`, exclusive) while preserving distinct large integers outside that range.

## Responses and errors

HTTP handlers return `T: std.Json`, `()`, or `notation.Response`, and fail with `notation.BadRequest` or types deriving `notation.Error`:

```blood [blood/packages/notation/response.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Response {
    @std.Json(rename: "statusCode")
    pub status: u64 = 200
    pub headers: Map<str, str> = Map.new()
    pub cookies: Vec<str> = []
    pub body: str = ""
    pub is_base64_encoded: bool = false
}

pub struct ResponseOptions {
    pub status: u64 = 200
    pub content_type: Option<str> = .None
    pub headers: Map<str, str> = Map.new()
    pub cookies: Vec<str> = []
}
```

Constructors `Response.text`, `Response.json<T>`, and `Response.binary` set default `content-type` headers (`text/plain; charset=utf-8`, `application/json`, and `application/octet-stream`) unless `options.content_type` overrides them. `Response.binary` base64-encodes bytes and sets `is_base64_encoded` to `true`.

`notation.Error` maps Blood error structs and enums to HTTP status codes and JSON bodies:

```blood [blood/packages/notation/error.blood]
@deriver(derive_error, attrs: ErrorAttrs)
pub trait Error {
    fn name(e: Self) -> str
    fn status(e: Self) -> u64
}

@derive(Copy)
pub struct ErrorAttrs {
    pub status: u64 = 0
}

@derive(std.Json)
pub struct Failure {
    pub error: str
    pub fields: std.json.Value
    pub status: u64
}
```

`derive_error` accepts only structs and enums. Each `status` must be `0` or between `400` and `599`. Enum variants inherit the enum's `status` unless overridden with a variant-level `@Error(status: ...)`. Declaring a field named `error` is refused because `Failure.http_body()` reserves `"error"` for the type or variant name.

| Outcome | HTTP response |
| :--- | :--- |
| JSON value | Status `200` with JSON-encoded `T: std.Json` |
| Unit return | Status `200` with body `"null"` for `()` |
| Explicit response | Status, headers, cookies, and body from `notation.Response` |
| Private error | Status `500` with `{"message":"Internal Server Error"}` when `status` is `0` |
| Client error | Configured `400..=599` status with `"error"` and fields from `notation.Error` |
| Unreadable event | Status `400` from `BadRequest.UnreadableEvent` |
| Unreadable parameter | Status `400` from `BadRequest.UnreadableParameter` |
| Unreadable claim | Status `403` from `BadRequest.UnreadableClaim` |

`BadRequest` is added automatically to the generated `catch` handler whenever a function declares parameters beyond a single `notation.Request`.

## Infrastructure-time type checks

`notation.check<T>(id, param)` registers a decoder check executed against the resolved JSON parameter value:

```blood [blood/packages/notation/check.blood]
pub fn check<T: std.Json>(id: str, param: str) needs { Infra }

@derive(std.Json)
pub struct CheckInput {
    pub id: str
    pub param: str
    pub value: std.json.Value
    @std.Json(omit_empty)
    pub mapping: Option<Computation> = .None
}

@derive(std.Json)
pub struct CheckResult {
    pub problem: str
    pub value: std.json.Value = .Null
}
```

The CLI invokes the compiled declaration executable with `NOTATION_CHECK=1`, passing `CheckInput` on stdin (up to 64 MiB). Checks are skipped while a parameter still contains `$$unknown` or `~physicalName` and run once deploy resolves concrete values.

## Declaration versus runtime types

| Type | Boundary |
| :--- | :--- |
| `notation.Id` | Declaration only |
| `notation.Output` | Declaration only |
| `notation.StateOutput` | Declaration only |
| `notation.Credential` | Declaration only |
| `notation.Joined` | Declaration only |
| `notation.Derived` | Declaration only |
| `notation.Request` | Runtime only |
| `notation.Response` | Runtime only |
| `notation.BadRequest` | Runtime only |
| `notation.Failure` | Runtime only |

Handlers receive resolved environment variables, Worker bindings, or service layers rather than marker structs. See [Types](../core/types.md) for end-to-end handler examples.
