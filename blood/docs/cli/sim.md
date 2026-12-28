# sim

`sim` runs Blood handlers locally without deploying or making cloud calls. Built for Blood projects using Notation Deploy, the simulator reads your app's declarations to discover HTTP routes, queue subscriptions, JWT authorizers, EventBridge rules, schedules, and Worker bindings, then prints a trace of every function that ran.

## Usage

Run `sim` in the folder of your app:

| Command | Behavior |
| :--- | :--- |
| `sim <method> <path> [body]` | Sends a request to a declared API Gateway route |
| `sim <method> <worker>[/path][?query] [body]` | Sends an HTTP request to a Worker |
| `sim <method> object:<namespace>:<name>[/path][?query] [body]` | Sends an HTTP request to a named Durable Object |
| `sim <function> <body>` | Invokes a non-HTTP function such as a queue consumer |
| `sim rpc:<worker>:<method> <args>` | Calls a Worker RPC method with a JSON array |
| `sim rpc:object:<namespace>:<name>:<method> <args>` | Calls a Durable Object RPC method with a JSON array |
| `sim queue:<worker> <batch>` | Delivers one JSON batch directly to a Worker queue handler |
| `sim tail:<worker> <events>` | Delivers a JSON array of trace events to a tail handler |
| `sim event <bus> <event>` | Publishes a JSON event to an EventBridge bus |
| `sim tick <schedule> [time]` | Triggers an EventBridge schedule at an RFC 3339 time |

`sim` loads your declarations with a local simulator account value automatically, so you do not need to set cloud credentials or account IDs.

## Options

| Option | Behavior |
| :--- | :--- |
| `--header 'Name: value'` | Sends an HTTP request header |
| `-H 'Name: value'` | Short form of `--header` |
| `--claims '<JSON>'` | Supplies simulated JWT claims to a protected API route |
| `--base64` | Marks the request body as base64-encoded |
| `--stage <name>` | Evaluates declarations for another stage |
| `--api <id>` | Selects a specific API when routes conflict |

`--header`, `-H`, and `--base64` are rejected for `event`, `tick`, RPC, `queue`, and `tail` calls. `--claims` is valid only for API routes configured with a JWT authorizer. `--api` requires an HTTP method and a path starting with `/`.

## HTTP routes and CORS

A path starting with `/` targets an API Gateway route. Supported methods are `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, and `OPTIONS`.

Send a query, a JSON payload, and a request header:

```sh [Terminal]
sim GET '/prices/tea?quantity=2'
sim POST /orders '{"id":"1","item":"tea"}'
sim GET /orders -H 'X-Tenant: acme'
```

A route without a `{proxy+}` catch-all segment is chosen before any route with one. After that, static path segments rank above `{param}` parameters. If two APIs tie on the same route, `sim` asks you to pass `--api <id>`.

- Query parameters with repeated keys are joined with `,` on API Gateway routes, while Workers receive the first value.
- A header given more than once is joined with `,`, or with `; ` for `Cookie`.
- Request `Cookie` headers are parsed into `cookies` and removed from `headers`.
- `OPTIONS` requests return `204` with matching CORS headers without calling a handler.
- Regular routes append configured CORS headers when the `Origin` header is permitted.
- Responses for `HEAD` and status codes `204`, `205`, and `304` omit the body.

## Cloudflare Queues

Call a producer to exercise [Worker delivery](../providers/cloudflare/queues.md), or send a batch directly to a handler.

```sh [Terminal]
sim GET 'submit?id=42'
sim queue:submit '{"queue":"shop--dev--jobs","messages":[{"id":"m1","timestamp":"2026-10-12T00:00:00Z","attempts":1,"body":{"id":"42"}}]}'
```

For producer calls, `sim` delivers each message immediately as a separate batch, retries failures up to `max_retries`, then forwards to the declared dead-letter queue or drops the message. It skips paused queues and HTTP pull consumers. It does not persist messages, wait for delays or call external Workers. Direct batch calls run once.

## SQS queues and retries

Call a queue consumer directly by its function ID to exercise the handler once:

```sh [Terminal]
sim ship '{"id":"1","item":"tea"}'
```

To exercise queue delivery, retries, and dead-letter routing, call the producer route that sends to the queue:

```sh [Terminal]
sim POST /orders '{"id":"1","item":"tea"}'
```

When a handler sends a message to a queue, `sim` delivers it to the function with an enabled event source mapping on that queue. If two functions read the same queue, `sim` stops with an error, because SQS gives each message to only one of them. If a consumer fails, `sim` retries immediately up to the queue's configured `maxReceiveCount` and prints `retry <queue> <attempt> of <max>`. After the final attempt, `sim` delivers the message to the dead-letter queue and prints `move <dlq> <body>`.

Without a dead-letter redrive policy, `sim` prints `retry <queue> until the message expires` and stops retrying. One `sim` run stops after 50 total function deliveries to prevent infinite queue loops.

## Protected routes and JWT claims

Supply simulated claims as a JSON object when testing a route with a JWT authorizer:

```sh [Terminal]
sim GET /profile --claims '{"sub":"ann","cognito:groups":["members"]}'
```

Claim values can be strings, numbers, booleans, or arrays of strings. Arrays are formatted as bracketed space-separated strings to match API Gateway HTTP API payloads. Null values and nested objects are rejected.

- Missing `iss` defaults to the authorizer's configured issuer, and missing `aud` or `client_id` defaults to its first configured audience.
- `sim` checks `iss`, audience overlap, and numeric `exp`, `iat`, and `nbf` timestamps against the current wall clock, returning `401` on failure.
- `sim` checks route `AuthorizationScopes` against `scope` and `scp` claims, returning `403` when no scope matches.

`sim` does not verify JWT signatures or contact an identity provider. An `Authorization` header alone supplies zero claims. See [API Gateway](../providers/aws/api-gateway.md) for authorizer configuration.

## EventBridge events and schedules

Publish an event to the default bus or a named bus, or trigger a schedule directly:

```sh [Terminal]
sim event default '{"source":"aws.s3","detail-type":"Object Created","detail":{"object":{"key":"invoice.pdf"}}}'
sim tick digest 2030-12-24T09:00:00Z
```

For `event`, the bus name `default` targets the default bus and any other name targets a named bus. The JSON payload must include `source`, `detail-type`, and `detail`. `sim` fills in `version`, `id`, `account`, `region`, `time`, and `resources` before matching enabled rules.

Pattern matching supports exact values, nested objects, value lists, `$or`, `exists`, `anything-but`, `numeric` comparisons (`=`, `>`, `<`, `>=`, `<=`), `prefix`, `suffix`, `equals-ignore-case`, `wildcard`, and `cidr`. As on EventBridge, `exists` looks only at values: a field that holds an object or an empty list counts as missing. When no rules match, `sim` prints `No matching rules on <bus>`.

For `tick`, the RFC 3339 timestamp is optional and defaults to the current wall clock. Disabled schedules fail with an error.

`sim` passes `detail` as the handler body for bus events and the full event JSON as the body for scheduled events. It supports only Lambda targets and does not simulate EventBridge asynchronous retries.

## Workers, Durable Objects, RPC, and tail

A target that does not start with `/` routes to a Worker or Durable Object by its declared ID:

```sh [Terminal]
sim POST views-record '{"page":"/"}'
sim GET 'views-count?page=/'
sim rpc:service:add '[20,22]'
sim GET object:visits:alice/
sim rpc:object:visits:alice:seen '[]'
sim tail:logger '[{"outcome":"ok","logs":[],"exceptions":[]}]'
```

RPC calls and `tail` calls require a JSON array argument. For Durable Objects, the object name follows the namespace ID (`object:<namespace>:<name>`). Fetch and RPC handlers on the same named object share that object's stored keys.

`sim` passes `queue`, `kv_namespace`, `json`, `plain_text`, `service`, and `durable_object_namespace` bindings into handlers. Service and Durable Object binding calls run inside the target Blood handler with that handler's own bindings, and earlier writes are visible to later reads in the same request.

Nested handler calls stop at a depth of 16 calls or 100 total binding calls to handlers in a single request. Calling an external service without a Blood handler stops the run. See [Workers](../providers/cloudflare/workers.md) and [Durable Objects](../providers/cloudflare/durable-objects.md) for binding declarations.

## Reading the trace

Each delivery prints the function name, request line or body, indented effects performed during the call, and the final result:

```text [Terminal]
create-order POST /orders {"id":"1","item":"tea"}
  send   sqs-queue:orders {"id":"1","item":"tea"}
  return 200 {"ok":true}

ship {"id":"1","item":"tea"}
  read   stock/tea
  write  stock/tea 9
  return {"shipped":true}
```

| Line | Meaning |
| :--- | :--- |
| `call` | Invoked a Worker or Durable Object RPC method |
| `fetch` | Sent a service or Durable Object fetch request |
| `reply` | Received a status code from a nested binding call |
| `read` | Read a key from KV or Durable Object storage |
| `write` | Wrote a key to KV or Durable Object storage |
| `delete` | Deleted a key from KV or Durable Object storage |
| `send` | Sent a message to Cloudflare Queues or SQS |
| `publish` | Published an event to an EventBridge bus |
| `return` | Returned an HTTP response or function value |
| `fail` | Returned an error payload |
| `retry` | Re-queued a failed message for another delivery |
| `move` | Moved a failed message to a dead-letter queue |

## Local state persistence

KV values and Durable Object keys persist in `.notation/sim.json` as a map of `<resource-id>/<key>` to string value.

On the first run, when `.notation/sim.json` does not exist, `sim` seeds the file with literal `KVValue` and `KVJsonValue` entries whose values contain no output references. Subsequent runs load `.notation/sim.json` and save all writes and deletions after the run finishes. Delete `.notation/sim.json` to reset local state to the initial seed.

## Simulator boundaries

| Area | Boundary |
| :--- | :--- |
| Runtime format | Runs Blood source directly rather than compiled WebAssembly or JavaScript |
| Auth verification | Skips JWT signature verification and identity provider calls |
| Storage and secrets | Omits D1, R2, Durable Object SQL, and Worker secrets |
| Worker traces | Runs `tail` only with trace event arrays you supply |
| EventBridge | Supports only Lambda targets and omits asynchronous retries |
| Cloud environment | Does not simulate IAM checks or access to a deployed account |

Use `workerd` (for example through Miniflare) to test compiled Worker bundles, JavaScript handlers, R2, Durable Object SQL, secrets, and automatic trace delivery. Use an isolated live stage to verify IAM permissions and real provider behavior.
