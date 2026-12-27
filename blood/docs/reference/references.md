# References

A reference names a field on a resource. The engine resolves it at a specific time. The first argument is the full resource ID from the graph, including any service prefix.

| Expression | Value | Dependency |
| --- | --- | --- |
| `notation.output("sqs-queue:orders", "QueueArn")` | Current or future ARN | Waits for the queue |
| `notation.optional_output(id, field)` | Output if the provider reports it | Waits for the producer and can omit the field |
| `notation.state_output("worker:front", "ScriptName")` | Script name at the start of deployment | No new ordering edge |
| `notation.credential(id, "value")` | A credential handle | Requires the issuer or source |
| `notation.Joined { parts }` | Text assembled after resolution | Includes the dependencies of the parts |
| `output.map { value: str => … }` | A value computed by the app | Waits for the input |
| `notation.all([a, b])` | A list in input order | Waits for every input |

## Output references

Prefer a resource's methods when they provide the field. `orders.arn()` and `worker.script_name()` keep provider field names in the library. The generic [resource handle](./resource-sdk.md) has `output`, `state_output` and `credential` methods.

Output names are case-sensitive. An optional output covers absence of the field on an existing resource. The producer still has to be part of the graph.

For an optional output, accept `Option<T>` in a map callback. A provider that omits the field gives the callback `.None`. Inside `notation.all` the missing entry keeps its position. If the provider might still change the field, the plan leaves the calculation pending.

## Text assembled from outputs

Build an ordered list of JSON values. A prefix can be known even when the destination is still pending.

```blood [infra/shop.blood]
let reference = notation.Joined {
    parts: [notation.value("queue="), notation.value(orders.arn())],
}
let _ = runtime.checkout.lambda_with(
    env: [("ORDER_SOURCE", .Joined(reference))],
)
```

Each part must resolve to a string or number. A credential must occupy a supported credential field on its own. Use `.Secret(key)` to give it to a Lambda or Worker.

## Derived values

`notation.Output`, `notation.Joined` and `notation.Derived` have a `map` method. The callback takes one argument. The declaration program decodes it as the type you give in the closure. The argument and result must implement `std.Json`. You can chain calls.

```blood [infra/shop.blood]
let stage = notation.Infra.stage()
let label = orders.arn().map { arn: str => "$stage/$arn" }
let size = label.map { name: str => name.len() }
```

Pass `.Derived(label)` for a string binding on a Worker or Lambda. Use `notation.value(size)` for a number in a JSON document. A map may return a list or struct, but the result must contain no further references.

`notation.all` returns a `notation.Derived`. It accepts a list of outputs or derived values. Use `notation.value` on each input to mix both in one list. Decode different result types as `Vec<std.json.Value>`. See [Resource wiring](../core/outputs-and-contributions.md#transform-an-output) for an example with two strings.

Keep the declarations in a consistent order each time the program runs. The engine passes the resolved input to the same callback in the compiled program. It can run more than once. A credential, a state reference or a resource's own generated name must be passed whole.

## State references

Only a contribution can take a state reference. Choose an immutable output. The engine reads the recorded value once for this deployment. On the first deploy there may be no value. A replacement cannot change that snapshot mid-run. This makes the previous host available during a [Durable Object transfer](../providers/cloudflare/durable-objects.md).

## Plans and cycles

A plan encodes a value it cannot resolve as `{"$unknown":"after-apply"}`. Treat the value as provisional. Deploy resolves it again with the actual outputs. A cycle may defer a contribution if the provider can create the resource without that part and update it later. See [Resource wiring](../core/outputs-and-contributions.md).
