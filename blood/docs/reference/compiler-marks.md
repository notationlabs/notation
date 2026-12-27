# Compiler attributes

Use Blood's `@derive` on the function, service or type that defines the contract. Pass the resulting handle to the infrastructure declaration. A derive makes the declaration available. It does not add anything to the deployment until you call it.

## AWS

| Attribute | Apply to | What it supplies |
| --- | --- | --- |
| `@derive(aws.Lambda)` | Function | `.lambda()` and `.lambda_with(...)`, request decoding and result handling |
| `@derive(aws.Queue)` with `@aws.Queue(id: "orders")` | Service | A typed SQS declaration and service implementations for senders |
| `@derive(aws.EventBus)` with `@aws.EventBus(id: "sales")` | Service | An event bus, event publishers and subscriptions |
| `@derive(aws.Detail)` | Detail type | A `.pattern(...)` constructor for filtering event details |
| `@derive(aws.Claims)` | Claims struct | Decoding for the claims supplied by an authorizer |

Use `@aws.Claims(name: "cognito:username")` on a field to read a claim with a different wire name. For a Lambda parameter, choose one source if the default would be wrong.

| Lambda parameter attribute | Source |
| --- | --- |
| `@aws.Lambda(header: "X-Tenant")` | Header |
| `@aws.Lambda(cookie: "sid")` | Cookie |
| `@aws.Lambda(body: true)` | JSON body, including a single primitive |
| `@aws.Lambda(text: true)` | Body decoded as UTF-8 |
| `@aws.Lambda(bytes: true)` | Body decoded to bytes |

See [the HTTP API examples](../providers/aws/api-gateway.md) and [the EventBridge filter example](../providers/aws/event-bridge.md).

## Cloudflare

| Attribute | Apply to | What it supplies |
| --- | --- | --- |
| `@derive(cloudflare.Worker)` | Fetch function | `.worker(...)` and a request adapter |
| `@derive(cloudflare.Kv)` with `@cloudflare.Kv(id: "counts")` | Service | A KV namespace and typed binding operations |
| `@derive(cloudflare.Object)` | Object handler | `.object(...)` with a namespace ID, exported class and host |
| `@derive(cloudflare.Rpc)` | Method function | `.rpc()` for the provider, `.call(...)` for the caller |
| `@derive(cloudflare.Tail)` | Trace handler | `.tail()` for the receiving Worker's methods |

For a Worker fetch function, use the request parameter attributes above with `@cloudflare.Worker` in place of `@aws.Lambda`. A raw `notation.Request` also gives access to the method, path and headers.

An RPC method serializes positional arguments and a result as JSON. A tail handler takes `Vec<cloudflare.TailEvent>`. See [Workers](../providers/cloudflare/workers.md) and [Durable Objects](../providers/cloudflare/durable-objects.md).

## JSON and errors

`@derive(std.Json)` defines the encoding for payloads, results and resource config. `@std.Json(rename_all: "camelCase")` selects a naming convention, and `@std.Json(rename: "field")` selects a single field's name.

Combine `@derive(std.Json, notation.Error)` with `@notation.Error(status: 409)` on a failure to return an HTTP conflict. Keep the error's fields safe to send to callers. See [the handler example](../authoring/compiler.md) for how the service, declaration and handler fit together.
