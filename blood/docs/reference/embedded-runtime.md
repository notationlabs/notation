# Embedded Runtime

Generated adapters in Notation Deploy let the same Blood handler run on AWS Lambda, inside a Cloudflare Worker, or under the local `sim` executable. Each adapter decodes incoming events into `notation.Request`, routes errors through `notation.Error`, and encodes `notation.Response` or JSON replies.

## Requests

Every generated `<fn>.handle` function receives a `notation.Request`:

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

| Field | Contents |
| :--- | :--- |
| `path` | Named path parameter values |
| `query` | Named query string values |
| `headers` | Header map with lowercase header names |
| `claims` | Decoded string claims from a route authorizer |
| `method` | HTTP method |
| `raw_path` | Raw request path |
| `raw_query` | Raw query string |
| `cookies` | Cookie strings provided separately by API Gateway |
| `body` | Raw transport payload |
| `is_base64_encoded` | Whether `body` is base64-encoded |
| `event` | Original Lambda event, SQS record, or Worker metadata |

### Request helpers

| Helper | Behavior |
| :--- | :--- |
| `request.cookie(name)` | Searches `cookies` and the lowercase `cookie` header for `name` |
| `request.bytes()?` | Returns raw bytes or decodes standard base64 when `is_base64_encoded` is true |
| `request.text()?` | Returns raw text or decodes base64 and validates UTF-8 |
| `notation.read_body<T>(request)?` | Calls `text()` and decodes JSON as `T` |
| `notation.read_param<T>(request, name, header, cookie, quoted)?` | Reads from header, cookie, path, or query and decodes as `T` |
| `notation.read_plain<T>(raw, quoted)?` | Decodes optional text as `T` |

Both `bytes()` and `text()` fail with `notation.BadRequest.UnreadableEvent` when decoding fails. `read_plain` treats literal `"null"` as invalid when `quoted` is `false` so unquoted scalars cannot masquerade as `.None`.

### Request errors

`notation.BadRequest` maps invalid requests to HTTP `400` and invalid or missing token claims to HTTP `403`:

```blood [blood/packages/notation/request.blood]
@derive(std.Json, Error)
@Error(status: 400)
pub enum BadRequest {
    UnreadableEvent
    UnreadableParameter { name: str }
    @Error(status: 403)
    UnreadableClaim { name: str }
}
```

## Responses

Handlers can return any `std.Json` value, `()`, or an explicit `notation.Response` when controlling status codes, headers, or cookies:

```blood [runtime/status.blood]
@derive(notation.aws.Lambda)
pub fn status(request: notation.Request) -> notation.Response {
    if request.method != "GET" {
        return notation.Response.text("Use GET", status: 405)
    }
    notation.Response.text("ready")
}
```

`notation.Response` serializes in API Gateway payload format 2.0:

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

| Constructor | Default content type |
| :--- | :--- |
| `notation.Response.text(body, options)` | `text/plain; charset=utf-8` |
| `notation.Response.json<T>(body, options)` | `application/json` |
| `notation.Response.binary(bytes, options)` | `application/octet-stream` |

All three constructors default `status` to `200`, accept `ResponseOptions`, and override `content-type` when `content_type` is `.Some(...)`. `binary` base64-encodes `bytes` and sets `is_base64_encoded` to `true`. On Cloudflare Workers, each entry in `cookies` becomes a separate `Set-Cookie` header.

## Errors and replies

Generated `<fn>.handle` functions return `notation.Reply`:

```blood [blood/packages/notation/sim.blood]
@derive(std.Json)
pub enum Reply {
    Ok(str)
    Http(Response)
    Failed(Failure)
}
```

`Reply.http_response()` converts `.Ok` into a `200` JSON response, returns `.Http` unchanged, and converts `.Failed` using `Failure.http_status()` and `Failure.http_body()`:

```blood [blood/packages/notation/error.blood]
@derive(std.Json)
pub struct Failure {
    pub error: str
    pub fields: std.json.Value
    pub status: u64
}
```

An error with `status: 0` is private: `http_status()` returns `500` and `http_body()` returns `{"message":"Internal Server Error"}`. An error with a status in `400`–`599` merges `{"error": "<Name>"}` with the serialized error fields.

## AWS runtime services

AWS Lambda programs wrap handler execution in `notation.aws.Events.Lambda` and provide live layers for every declared service dependency.

### `notation.aws.Events`

`notation.aws.Events` drives the Lambda Runtime API loop in generated entrypoints:

| Operation | Description |
| :--- | :--- |
| `notation.aws.Events.next()` | Waits for and returns the next `Option<notation.Request>` |
| `notation.aws.Events.reply(reply)` | Sends the encoded HTTP, batch-item failure, or error response |

For SQS events, `notation.aws.Events.Lambda` splits `Records` into individual `notation.Request` calls whose `event` holds the record JSON, and reports failed records via `batchItemFailures`. For EventBridge events, `body` contains the event `detail` JSON except for `aws.events` schedule ticks, where the full event is passed through so `notation.aws.Tick` decodes `id` and `time`.

### `notation.aws.Env`

Handlers requesting `needs { notation.aws.Env }` call `notation.aws.Env.get(name)?`, which fails with `notation.aws.MissingVariable { name }` when a name is undeclared or absent:

| Layer | Behavior |
| :--- | :--- |
| `notation.aws.Env.Live(names)` | Restricts reads to the declared variable allowlist and reads `std.sys.Env` |
| `notation.aws.Env.Sim` | Reads text bindings from `notation.Sim.call().env` and stops on unresolved outputs |

Variable names must be at least `2` characters, start with an ASCII letter, and contain only ASCII letters, digits, and `_`.

### Messaging layers

Derived SQS queues and EventBridge buses provide `.Live` and `.Sim` layers:

- **Queues** – `Live` calls `AmazonSQS.SendMessage` using the queue URL environment variable derived by replacing `-` with `_`. For FIFO queues ending in `.fifo`, it sets `MessageGroupId: "all"` and a SHA-256 deduplication ID per call.
- **Event buses** – `Live` calls `AWSEvents.PutEvents` using the bus name environment variable derived by replacing `-` with `_`. Any entry returning `ErrorCode` fails the invocation.

## Cloudflare runtime services

Cloudflare Workers expose bindings through `notation.cloudflare.Env`, and Durable Objects add per-object storage through `notation.cloudflare.Storage`.

### `notation.cloudflare.Env`

`notation.cloudflare.Env` invokes named bindings via `Env.invoke(binding, operation, payload) -> str`. Typed helpers wrap it and fail with `notation.cloudflare.BadBinding { name }` on decode errors or invalid calls:

| Helper | Behavior |
| :--- | :--- |
| `notation.cloudflare.text(name)` | Reads a `plain_text` binding or Worker secret |
| `notation.cloudflare.json<T>(name)` | Reads and decodes a `json` binding |
| `notation.cloudflare.version_metadata(name)` | Decodes `VersionMetadata` with `id`, `tag`, and `timestamp` |
| `notation.cloudflare.store_secret(name)` | Reads a Secrets Store binding value |
| `notation.cloudflare.d1_query<T>(name, query, args, allow_replicas)` | Decodes rows as `Vec<T>`. A failed query raises `D1Error { name, message }` |
| `notation.cloudflare.queue_send(name, body, delay_seconds)` | Sends JSON. A failed send raises `QueueSendError { name, message }` |
| `notation.cloudflare.kv_get(name, key, cache_ttl)` | Reads an optional string from a KV namespace |
| `notation.cloudflare.kv_put(name, key, value)` | Writes a string value to a KV namespace |
| `notation.cloudflare.kv_delete(name, key)` | Deletes a key from a KV namespace |
| `notation.cloudflare.read_kv_json<T>(name, key, cache_ttl)` | Decodes a KV JSON document, failing with `KvJsonError` on invalid JSON |
| `notation.cloudflare.fetch(name, url, request)` | Sends an HTTP request to a service binding |
| `notation.cloudflare.object_fetch(name, object_name, url, request)` | Sends an HTTP request to a named Durable Object |
| `notation.cloudflare.rpc<T>(binding, method, args)` | Invokes an RPC method on a service binding |
| `notation.cloudflare.object_rpc<T>(binding, name, method, args)` | Invokes an RPC method on a named Durable Object |
| `notation.cloudflare.r2_list(name, options)` | Lists objects returning `R2Page` |
| `notation.cloudflare.r2_head(name, key)` | Returns optional `R2Object` metadata |
| `notation.cloudflare.r2_get(name, key)` | Returns optional raw bytes decoded from base64 |
| `notation.cloudflare.r2_put(name, key, bytes, options)` | Uploads base64-encoded bytes with `PutOptions` metadata |
| `notation.cloudflare.r2_delete(name, key)` | Deletes an object from an R2 bucket |

`read_kv_json` returns `.None` only when the key is missing. A stored document that fails JSON parsing or decoding as `T` fails with `notation.cloudflare.KvJsonError { key, message }` even if `T` has optional fields.

`notation.cloudflare.Env.Sim` supports `plain_text`, `json` without unresolved outputs, `queue-send`, and `kv_namespace` operations (`kv-get`, `kv-put`, `kv-delete`). Calling other operations under `sim` stops execution and reports that `workerd` is required.

### `notation.cloudflare.Storage`

Only Durable Object handlers and RPC methods may request `notation.cloudflare.Storage`. Decoding failures raise `notation.cloudflare.BadStorage {}`:

| Helper | Behavior |
| :--- | :--- |
| `notation.cloudflare.object_name()` | Returns `Option<str>` for the name passed to `getByName` |
| `notation.cloudflare.storage_get<T>(key)` | Returns `Option<T>` from object storage |
| `notation.cloudflare.storage_put<T>(key, value)` | Persists a JSON-encoded value under `key` |
| `notation.cloudflare.storage_delete(key)` | Deletes `key` and returns whether it existed |
| `notation.cloudflare.storage_list<T>(prefix)` | Lists stored entries matching `prefix` as `Map<str, T>` |
| `notation.cloudflare.sql<T>(query, args)` | Executes a SQLite query with `?` placeholders and decodes rows as `Vec<T>` |

`notation.cloudflare.Storage.Sim` supports `name`, `get`, `put`, `delete`, and `list` using `<owner>:<encodedObjectName>/<key>` in the simulator store. SQLite queries and container operations stop the simulation and require `workerd`.

## Local simulator protocol

`notation.Sim` records effects when executing handlers locally via `sim` or unit tests:

```blood [blood/packages/notation/sim.blood]
@derive(std.Json, Eq)
pub struct Call {
    pub function: str
    pub request: Request
    pub store: Map<str, str>
    pub bindings: Map<str, str> = Map.new()
    pub env: Map<str, std.json.Value> = Map.new()
    @std.Json(omit_empty)
    pub workers: Map<str, Map<str, std.json.Value>> = Map.new()
}

@derive(std.Json, Eq)
pub enum Effect {
    Fetch { function: str, method: str, path: str }
    Respond { function: str, status: u64 }
    Read { resource: str, key: str }
    Write { resource: str, key: str, value: str }
    Delete { resource: str, key: str }
    Send { resource: str, body: str }
    Publish { resource: str, source: str, detail_type: str, detail: str }
}

@derive(std.Json)
pub struct Outcome {
    pub reply: Option<Reply>
    pub effects: Vec<Effect>
}
```

`notation.Sim.Program(input)` reads `Call` and writes `Outcome` JSON on exit. Writes and deletes mutate the in-memory `store` so subsequent reads in the same call observe them. Nested `enter()` calls are capped at depth `16` and `100` total calls to catch cycles.

## State records and locking

Live Blood deployments share the exact SQLite schema and record format of `@notation/durable` and `@notation/state` so either CLI can deploy over state written by the other:

```blood [blood/packages/cli/state.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Record {
    pub id: str
    @std.Json(rename: "type")
    pub kind: str
    @std.Json(omit_empty, rename: "kind")
    pub category: str = ""
    pub provider: str
    pub group: Option<notation.Group>
    pub config: Map<str, std.json.Value>
    pub params: Map<str, std.json.Value>
    pub output: Map<str, std.json.Value> = Map.new()
    @std.Json(omit_empty)
    pub depends_on: Option<Vec<str>> = .None
    @std.Json(omit_empty)
    pub pending_update: Option<PendingUpdate> = .None
    pub needs_read: bool = false
    pub last_operation: Operation = .Create
    pub last_operation_at: str = ""
    @std.Json(omit_empty)
    pub retired: Vec<Retired> = []
}

@derive(std.Json, Copy, Eq)
@std.Json(rename_all: "kebab-case")
pub enum Operation {
    Creating
    Create
    Update
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct PendingUpdate {
    pub depends_on: Vec<str>
    pub fields: Vec<str>
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Retired {
    pub config: Map<str, std.json.Value>
    pub params: Map<str, std.json.Value>
    pub output: Map<str, std.json.Value>
    pub depends_on: Vec<str>
    pub retired_at: str
}
```

### SQLite stores and holds

`State.Sqlite` opens `NOTATION_DATABASE_PATH` or `.notation/workflows.db` with a `5000` ms busy timeout and uses two logical store names inside the `stores` table:

| Store name | Key format |
| :--- | :--- |
| `notation/resource-state` | `<app>%3A<stage>:<resourceId>` |
| `notation/deployment-hold` | `<app>:<stage>` |

Each Blood deploy identifies itself with `blood:<uuidv7>` in the hold row's `holder.executionId`. Leases last `60_000` ms and renew every `15_000` ms in a background task while cloud calls run. Every state write and removal re-checks the hold inside an immediate SQLite transaction before mutating rows.

### Shared state and stateless drivers

When `notation.App.state` is set, `State.Shared` sends `records`, `lock`, `write`, `remove`, `renew`, and `unlock` requests to the coordinator with `curl`. An app with a pinned `url` and a token in an environment variable doesn't need `@notation/cli` for this. For any other token source, and to create a managed store, the CLI runs `@notation/cli state access` once and reads the address and the token from its output.
