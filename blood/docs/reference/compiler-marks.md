# Derive Attributes

Notation Deploy replaces TypeScript JSDoc `@declaration` and `@resource` marks with `@derive` traits and companion attributes on functions, services, and types. A derive generates declaration helpers, runtime adapters, and simulator layers without registering any resource until infrastructure code calls the generated constructor.

## Function derive rules

`notation.aws.Lambda`, `notation.cloudflare.Worker`, `notation.cloudflare.Object`, `notation.cloudflare.Rpc`, `notation.cloudflare.QueueHandler`, and `notation.cloudflare.Tail` share `notation.function_items` for adapter generation and parameter binding.

### Generated IDs and service scoping

Without an explicit `id` option, `function_id` derives the resource ID from the function path after the `runtime` namespace (or after the app namespace if no `runtime` namespace exists) in kebab-case. For example, `shop.runtime.views.count` becomes `views-count`.

`outer_service` extracts the path up to and including the first capitalized segment, so `shop.ViewCounts.Read` shares the resource offer of `shop.ViewCounts`.

### Parameter attributes

Function parameters use `notation.ParamAttrs` via the owning derive's attribute namespace (such as `@notation.aws.Lambda(...)`, `@notation.cloudflare.Worker(...)`, or `@notation.cloudflare.Object(...)`):

| Attribute | Source |
| :--- | :--- |
| `header: "Name"` | Lowercased HTTP header |
| `cookie: "name"` | Cookie from `request.cookies` or the `cookie` header |
| `body: true` | JSON body including scalar values |
| `text: true` | Full body decoded as UTF-8 |
| `bytes: true` | Full body decoded as raw bytes |

At most one attribute may appear on a parameter. `header` and `cookie` apply only to `str`, numeric scalars, `bool`, or `Option` of those types.

### Default parameter binding

Without attributes, parameters bind according to type:

- **Raw request** – At most one parameter of type `notation.Request` is passed through unchanged with no attributes.
- **Token claims** – On `notation.aws.Lambda`, at most one parameter whose type implements `notation.aws.Lambda` (derived via `notation.aws.Claims`) decodes from `request.claims` with no attributes.
- **Plain URL parameters** – `str`, numeric scalars, `bool`, and `Option` of those types decode from `path` first and `query` second.
- **JSON body** – At most one remaining non-plain parameter decodes as JSON from the request body. Optional body types are refused.

Generated `<fn>.handle` functions catch declared errors plus `notation.BadRequest` when parameters are decoded, returning `notation.Reply`.

### Reserved service restriction

Functions may only declare `needs` on user services or the runtime services explicitly allowed by the owning derive. Requesting any other `std.*`, `notation.*`, `aws.*`, or `cloudflare.*` service refuses the derive.

## AWS attributes

### `@derive(notation.aws.Lambda)`

Applies to functions and generates `<fn>.lambda()`, `<fn>.lambda_with(options)`, and `<fn>.handle(request)` returning `notation.aws.Function<E, C>`. Allowed runtime services are `notation.aws.Env` plus user services.

| Option | Detail |
| :--- | :--- |
| `LambdaOptions.id` | Optional explicit resource ID |
| `LambdaOptions.timeout` | Execution timeout from `1` to `900` seconds |
| `LambdaOptions.memory` | Memory from `128` to `10240` MB |
| `LambdaOptions.concurrency` | Optional reserved concurrent executions |
| `LambdaOptions.env` | List of `(name, notation.aws.Variable)` pairs |
| `LambdaOptions.policy` | Additional IAM policy statements |

When a function takes a single body parameter (aside from an optional `notation.Request` or claims), `E` equals that body type so SQS queues and EventBridge rules can subscribe it with compile-time type checking.

### `@derive(notation.aws.Queue)`

Applies to a top-level service declaring exactly one operation `fn send(msg: T)` and requires `@notation.aws.Queue(id: "...")`. Generates `<S>.Sim`, `<S>.Live`, `<S>.queue()`, and `<S>.queue_with(options)`.

| Option | Detail |
| :--- | :--- |
| `fifo` | Enables FIFO queue creation and forces replacement if changed |
| `visibility_timeout` | Hide duration from `0` to `43200` seconds |
| `message_retention_period` | Retention from `60` to `1209600` seconds |
| `delay_seconds` | Delivery delay from `0` to `900` seconds |
| `receive_message_wait_time` | Long-poll wait from `0` to `20` seconds |
| `maximum_message_size` | Maximum payload from `1024` to `1048576` bytes |
| `content_based_deduplication` | Drops duplicate FIFO payloads within 5 minutes |
| `deduplication_scope` | `.MessageGroup` or `.Queue` for FIFO queues |
| `fifo_throughput_limit` | `.PerQueue` or `.PerMessageGroupId` for FIFO queues |

FIFO-only options require `fifo: .Some(true)`. Setting `fifo_throughput_limit: .Some(.PerMessageGroupId)` requires `deduplication_scope: .Some(.MessageGroup)`.

Standalone queues declared with `notation.aws.queue<T>(NamedQueueOptions)` accept the same fields plus a required `id`. `QueueNode.dead_letters` requires matching FIFO settings on both queues, and `QueueNode.subscribe_with` enforces `batch_size` ranges (`1`–`10` for FIFO, `1`–`10000` for standard) and forbids `maximum_batching_window` on FIFO queues.

### `@derive(notation.aws.EventBus)`

Applies to a top-level service whose operations each take one struct parameter and return `()`, requiring `@notation.aws.EventBus(id: "...")`. Generates `<S>.Bus`, `<S>.Sim`, `<S>.Live`, `<S>.event_bus()`, and `<S>.default_event_bus()`.

Each operation's PascalCase name becomes the EventBridge `detail-type`, and the first dot-separated segment of the service's full path becomes `source`. `Event.subscribe` accepts `RuleOptions`:

| Field | Detail |
| :--- | :--- |
| `id` | Optional rule ID |
| `enabled` | Defaults to `true` |
| `retry` | Optional `RetryOptions` with `attempts` up to `185` and `age` from `60` to `86400` seconds |
| `event_id` | Optional `notation.aws.Text` envelope filter for event ID |
| `version` | Optional `notation.aws.Text` envelope filter for event version |
| `time` | Optional `notation.aws.Text` envelope filter for event timestamp |
| `account` | Optional `notation.aws.Text` envelope filter for AWS account ID |
| `in_region` | Optional `notation.aws.Text` envelope filter for AWS region |
| `resources` | Optional `notation.aws.Text` envelope filter for resource ARNs |

### `@derive(notation.aws.Detail)`

Applies to structs used as EventBridge event details. Generates `<T>.Pattern` and `<T>.pattern(options)` returning `notation.aws.Pattern<T>`, forwarding `@std.Json(rename: "...")` attributes onto the generated pattern struct.

| Field type | Pattern option type |
| :--- | :--- |
| String | `notation.aws.Text` |
| Numeric scalar | `notation.aws.Number<T>` |
| Boolean or fieldless enum | `notation.aws.Choice<T>` |
| Nested detail struct | `notation.aws.Pattern<T>` |

`Option<T>` and `Vec<T>` unwrap to the option type of `T`. Other field types such as maps and enums with payloads are skipped.

| Filter enum | Variants |
| :--- | :--- |
| `notation.aws.Text` | `.Any`, `.Exists`, `.Matches`, `.Is`, `.OneOf`, `.IsNot`, `.NoneOf`, `.StartsWith`, `.EndsWith`, `.Like` |
| `notation.aws.Number<T>` | `.Any`, `.Exists`, `.Matches`, `.Is`, `.OneOf`, `.IsNot`, `.NoneOf`, `.Above`, `.AtLeast`, `.Below`, `.AtMost`, `.Between { from, to }` |
| `notation.aws.Choice<T>` | `.Any`, `.Exists`, `.Matches`, `.Is`, `.OneOf` |

`pattern_of` resolves each field's wire name by checking `snake_case`, `camelCase`, `PascalCase`, and `kebab-case` against `std.Json` decoding of `T`.

### `@derive(notation.aws.Claims)`

Applies to structs representing authorizer JWT claims. Generates `claims_type()`, `from_token(claims)`, and `impl notation.aws.Lambda for {T}` so Lambda derives recognize the struct as claims instead of a request body.

Use `@notation.aws.Claims(name: "cognito:groups")` on a field to read a claim whose wire name differs from the field name. Supported field types are `str`, numeric scalars, `bool`, `Option` of those types, and `Vec<str>`. Missing `Vec<str>` claims decode as an empty list, and bracketed space-delimited strings like `[admin staff]` are split automatically.

## Cloudflare attributes

### `@derive(notation.cloudflare.Worker)`

Applies to fetch functions and generates `<fn>.worker(options)` and `<fn>.handle(request)` returning `notation.cloudflare.Endpoint<E>`. Allowed runtime services are `notation.cloudflare.Env` plus user services.

| Option | Detail |
| :--- | :--- |
| `WorkerOptions.id` | Optional Worker ID up to `63` DNS-label characters |
| `WorkerOptions.compatibility_date` | Required `std.time.Date` runtime compatibility date |
| `WorkerOptions.compatibility_flags` | Additional compatibility flags |
| `WorkerOptions.url` | Serves on `workers.dev` when `true` |
| `WorkerOptions.previews_enabled` | Optional preview URL toggle requiring `url: true` |
| `WorkerOptions.observability` | `Observability` with `enabled` and `head_sampling_rate` in `0` to `1` |
| `WorkerOptions.logpush` | Enables Logpush when `true` |
| `WorkerOptions.bindings` | List of `(name, notation.cloudflare.Binding)` pairs |
| `WorkerOptions.methods` | Attached `notation.cloudflare.Method` RPC, queue or tail handlers |
| `WorkerOptions.tail_consumers` | IDs of other Workers receiving tail events |
| `WorkerOptions.identity` | Optional `notation.Identity` for stateless Workers |

Every Worker automatically includes the `nodejs_compat` compatibility flag.

### `@derive(notation.cloudflare.Kv)`

Applies to a service declaring `fn get(key: str) -> Option<T>`, `fn put(key: str, value: T)`, or both, and requires `@notation.cloudflare.Kv(id: "...")`. Generates `<S>.Sim`, `<S>.Live`, and `<S>.kv()`.

Nested services such as `ViewCounts.Read` share the outer service's KV namespace ID and offer, allowing read-only functions to bind the same namespace without exposing `put`.

### `@derive(notation.cloudflare.Object)`

Applies to a Durable Object fetch function and generates `<fn>.object(options)` and `<fn>.handle(request)` returning `notation.cloudflare.DurableObject`. Allowed runtime services are `notation.cloudflare.Env`, `notation.cloudflare.Storage`, and user services.

| Option | Detail |
| :--- | :--- |
| `ObjectOptions.id` | Stable namespace ID kept across renames or moves |
| `ObjectOptions.class_name` | Exported class name other than `"default"` |
| `ObjectOptions.host` | Worker ID exporting and hosting the class |
| `ObjectOptions.methods` | Attached `notation.cloudflare.Method` RPC handlers |
| `ObjectOptions.protect` | Defaults to `true` to guard against accidental deletion |
| `ObjectOptions.container` | Optional `notation.cloudflare.Container` configuration |

`ObjectOptions.methods` cannot include queue or tail handlers. Declare them on the hosting Worker.

### `@derive(notation.cloudflare.Rpc)`

Applies to functions with JSON-serializable positional arguments and a JSON return value (or `()`). Generates `<fn>.rpc()`, `<fn>.rpc_with(options)`, `<fn>.call(args...)`, and `<fn>.handle(request)`.

| Property | Detail |
| :--- | :--- |
| Allowed services | `notation.cloudflare.Env`, `notation.cloudflare.Storage`, plus user services |
| Return restriction | Cannot return `notation.Response` |
| Method name option | `RpcOptions.name` overrides the function name |
| Client handle | `notation.cloudflare.RpcCall<T>` with `.named()`, `.send()`, and `.send_to()` |

`notation.cloudflare.Storage` is allowed only when the RPC method is attached to a Durable Object, not a plain Worker. Reserved runtime names (`constructor`, `prototype`, `__proto__`, `dup`, `then`, `fetch`, `connect`, `alarm`, `webSocketMessage`, `webSocketClose`, `webSocketError`, `tail`, `tailStream`, `queue`, `scheduled`, `email`, `ctx`, `env`) are refused.

### `@derive(notation.cloudflare.QueueHandler)`

A [queue handler](../providers/cloudflare/queues.md) takes a single `notation.cloudflare.QueueBatch<T>` and returns `()`. The derive generates `<fn>.queue()` for the Worker's `methods` list and `<fn>.handle(request)` for batch delivery. A handler can use `notation.cloudflare.Env` and user services.

### `@derive(notation.cloudflare.Tail)`

Applies to a function taking a single `Vec<T>` parameter (typically `Vec<notation.cloudflare.TailEvent>`) and returning `()`. Generates `<fn>.tail()` and `<fn>.handle(request)`. Tail handlers allow `notation.cloudflare.Env` plus user services and must be attached to a Worker, never a Durable Object.

## JSON and error attributes

### `@derive(std.Json)`

Generates JSON encoding and decoding for handler payloads, results, error types, and resource config structs:

| Attribute | Effect |
| :--- | :--- |
| `@std.Json(rename_all: "camelCase")` | Renames every field or variant according to the case convention |
| `@std.Json(rename: "wireName")` | Overrides the serialized key of a single field or variant |
| `@std.Json(omit_empty)` | Omits empty strings, empty lists, or `.None` values from output |

### `@derive(notation.Error)`

Applies to structs or enums returned in `fails { ... }` clauses. Pair it with `@derive(std.Json)` so generated `<fn>.handle` adapters serialize error fields:

```blood [runtime/errors.blood]
@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct SoldOut {
    pub item: str
}
```

| Rule | Requirement |
| :--- | :--- |
| Status range | `0` for private errors or an HTTP status from `400` to `599` |
| Enum variants | Inherit the enum's status unless overridden by a variant attribute |
| Field names | Cannot declare a field named `error` |

Private errors (`status: 0`) respond with HTTP `500` and `{"message":"Internal Server Error"}`. Exposed errors return their configured status with `{"error": "<Name>"}` merged with the error's serialized fields.
