# Types at the runtime boundary

A Blood handler declares the values it accepts, the services it needs, its result and the failures it can report. The generated entry point converts each incoming value before calling it.

## Request arguments

| Argument | Source |
| --- | --- |
| A plain parameter such as `item: str` | A matching path parameter, then the query string |
| A plain `Option<T>` | The value if supplied, otherwise `.None` |
| A parameter marked as a header | A case-insensitive header lookup |
| A parameter marked as a cookie | The named cookie |
| A JSON body type | The decoded request body or message |
| `notation.Request` | The request and event without reducing them to named arguments |
| A claims type | The claims supplied by the route's JWT authorizer |

Text parameters use the literal string. A numeric parameter must decode as the requested number type. A missing optional value and the literal query text `null` have different meanings. The text `null` is not a number. A bad request normally produces HTTP 400 before the function runs. A verified token without the required claims can produce 403.

See [HTTP API](../providers/aws/api-gateway.md) for the parameter attributes and authorizer declarations.

## Messages

Use `@derive(std.Json)` on structured payloads and results. The names emitted by that implementation form the contract. To accept a camel case property in a snake case struct, use `@std.Json(rename_all: "camelCase")` or a field-level rename.

The queue declaration and the subscriber share a message type. The Lambda adapter decodes a batch one message at a time and records failures for the corresponding messages. An EventBridge handler can take the typed detail or read event metadata from the request. A Worker RPC method takes positional JSON arguments. A mismatched argument count or a decoding error rejects the call.

## Results

A JSON result is encoded once. Use `notation.Response` to choose status, headers, cookies or a binary body. An error with `@derive(std.Json, notation.Error)` and `@notation.Error(status: 409)` can describe a domain failure such as an item being sold out. See [the shop example](../core/types.md) and [runtime functions](./embedded-runtime.md).

## Infrastructure values

`notation.Output`, `notation.StateOutput` and `notation.Credential` are declaration types. A handler gets the resolved binding or the service that uses it. See [References](./references.md) for when each one resolves.
