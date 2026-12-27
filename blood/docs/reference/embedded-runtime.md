# Embedded runtime

Generated adapters let the same Blood function run behind an HTTP API, in a Worker or under [sim](../cli/sim.md). The adapter handles decoding and replies. The handler declares the services it can call.

## notation.Request

| Field | Contents |
| --- | --- |
| `method`, `raw_path`, `raw_query` | HTTP method, path and query text |
| `path`, `query` | Named path and query values |
| `headers` | Text values with lowercase header names |
| `cookies` | Cookies provided separately by API Gateway |
| `claims` | Text claims from the authorizer |
| `body`, `is_base64_encoded` | Transport payload and encoding flag |
| `event` | Original Lambda event or queue record, or Worker request metadata |

`request.cookie("sid")` checks the cookie list and the Cookie header. `request.bytes()?` decodes a base64 body when needed. `request.text()?` also checks that decoded bytes are UTF-8. Both readers can fail with `notation.BadRequest`.

## notation.Response

```blood [runtime/status.blood]
@derive(aws.Lambda)
pub fn status(request: notation.Request) -> notation.Response {
    if request.method != "GET" {
        return notation.Response.text("Use GET", status: 405)
    }
    notation.Response.text("ready")
}
```

| Constructor | Default content type | Input |
| --- | --- | --- |
| `notation.Response.text` | `text/plain; charset=utf-8` | `str` |
| `notation.Response.json` | `application/json` | A value with `std.Json` |
| `notation.Response.binary` | `application/octet-stream` | Bytes |

All three accept the fields of `notation.ResponseOptions`. `status` defaults to 200. Set `content_type` to `.Some(...)` to override the default. `headers` is a string map and `cookies` is a list of cookie strings. The Worker emits separate Set-Cookie headers. The Lambda response uses the API Gateway payload format.

## Service access

An AWS handler can declare `needs { aws.Env }` and call `aws.Env.get("KEY")?` for a declared variable. Unknown or absent names fail with `aws.MissingVariable`. For sending messages use a [queue service](../providers/aws/sqs.md). For publishing events use an [event bus](../providers/aws/event-bridge.md).

A Worker with `cloudflare.Env` can read text, JSON, metadata, secrets and [resource bindings](../providers/cloudflare/workers.md#bindings). A method on a Durable Object can also use [object storage](../providers/cloudflare/durable-objects.md). A missing or incompatible binding can fail with `cloudflare.BadBinding`.

## Local execution

A test can provide a layer directly. The simulator instead constructs a call and runs the handler with local implementations. It reports effects such as queued messages. It has no deployed secrets or remote SQL database. Use a real target runtime to verify code that depends on those facilities.
