# References

Notation Deploy models deploy-time outputs, credentials, prior-state snapshots, assembled strings, and lazy computations as JSON-serializable marker structs in `namespace notation`.

## Reference types

Every reference serializes to a JSON object with a single marker key:

```blood [blood/packages/notation/value.blood]
@derive(std.Json)
pub struct Output {
    @std.Json(rename: "$$output")
    pub of: OutputOf
}

@derive(std.Json, Eq)
pub struct OutputOf {
    pub resource: str
    pub name: str
    @std.Json(omit_empty)
    pub optional: Option<bool> = .None
}

@derive(std.Json)
pub struct StateOutput {
    @std.Json(rename: "$$state")
    pub of: OutputOf
}

@derive(std.Json)
pub struct Joined {
    @std.Json(rename: "$$text")
    pub parts: Vec<std.json.Value>
}
```

Credentials and derived computations use the same marker pattern:

```blood [blood/packages/notation/credentials.blood]
@derive(std.Json, Eq)
pub struct Credential {
    @std.Json(rename: "$$credential")
    pub of: OutputOf
}
```

```blood [blood/packages/notation/derived.blood]
@derive(std.Json)
pub struct Derived {
    @std.Json(rename: "$$derived")
    pub of: Computation
}

@derive(std.Json)
pub struct Computation {
    pub input: std.json.Value
    @std.Json(omit_empty)
    pub index: Option<u64> = .None
}
```

Use the constructors or resource handle methods to create references:

| Expression | Wire marker |
| :--- | :--- |
| `notation.output(id, field)` | `$$output` |
| `notation.optional_output(id, field)` | `$$output` with `optional: true` |
| `notation.state_output(id, field)` | `$$state` |
| `notation.credential(id, field)` | `$$credential` |
| `notation.Joined { parts }` | `$$text` |
| `notation.all(refs)` | `$$derived` without `index` |
| `ref.map(compute)` | `$$derived` with `index` |

The first argument `id` is the full graph resource ID including any provider prefix, such as `sqs-queue:orders` or `worker:front`. Output field names are case-sensitive.

## Output references

Prefer typed methods on resource handles such as `orders.arn()` or `worker.script_name()` when available. Generic resource handles also expose `output`, `state_output`, and `credential` methods documented in [Resource SDK Reference](./resource-sdk.md).

Placing an `Output` or `Credential` in a resource parameter adds the producer's ID to `depends_on` unless the reference points to the resource's own generated name field returned by `notation.physical_field(kind)`. Referencing an undeclared resource fails validation in `missing_outputs`.

`notation.optional_output(id, field)` sets `optional: true` on `OutputOf`. The producer must still be declared and deployed first, and the consuming field is omitted if the producer reports no value for that output after apply.

## Joined text

`notation.Joined` concatenates literal values, outputs, and derived values into a string after resolution:

```blood [infra/shop.blood]
let reference = notation.Joined {
    parts: [notation.value("queue="), notation.value(orders.arn())],
}
let _ = runtime.checkout.lambda_with(
    env: [("ORDER_SOURCE", .Joined(reference))],
)
```

Each part must resolve to a string or number. `invalid_derivation` rejects any `$$credential` or `$$state` marker nested inside `$$text`. Pass a `Credential` whole in a supported secret or credential field instead.

## Derived values

`Output`, `Joined`, and `Derived` each expose `.map`, and `notation.all` combines multiple references into a list:

```blood [blood/packages/notation/derived.blood]
pub fn all<T: std.Json>(refs: [T]) -> Derived needs { Infra }
pub fn Output.map<T: std.Json, U: std.Json>(ref: Output, compute: T -> U) -> Derived needs { Infra }
pub fn Joined.map<T: std.Json, U: std.Json>(joined: Joined, compute: T -> U) -> Derived needs { Infra }
pub fn Derived.map<T: std.Json, U: std.Json>(derived: Derived, compute: T -> U) -> Derived needs { Infra }
```

Callbacks run inside the compiled declaration program when the CLI supplies the resolved input under `NOTATION_CHECK=1`:

```blood [infra/shop.blood]
let stage = notation.Infra.stage()
let label = orders.arn().map { arn: str => "$stage/$arn" }
let size = label.map { name: str => name.len() }
```

Pass `.Derived(label)` for a string environment variable or Worker binding, and `notation.value(size)` inside a JSON parameter. For an optional output, type the callback argument as `Option<T>`; missing fields pass `.None`.

`notation.all` accepts elements that encode to `$$output`, `$$derived`, or `$$text`, refusing any other input. Use `notation.value` on each element to mix outputs and derived values in one list, and decode heterogeneous lists as `Vec<std.json.Value>`.

### Mapping constraints

| Rule | Behavior |
| :--- | :--- |
| JSON codec | Callback argument `T` and return `U` must implement `std.Json` |
| Nested references | Returning any reference marker at any depth is refused |
| Credentials and state | Passing `$$credential` or `$$state` into `map`, `all`, or `Joined` is refused |
| Call order | `Infra.mapping` assigns sequential indices verified against input equality |

`holds_reference` rejects `$$output`, `$$credential`, `$$state`, `$$text`, `$$derived`, `$$unknown`, and `~physicalName` anywhere inside a callback result. Declare outputs and derived values in the same order on every run; if the input at a mapping index changes between planning and callback evaluation, the check refuses the run.

## State references

`notation.state_output(resource, name)` reads an attribute from the state snapshot captured when planning or deploying begins:

| Rule | Behavior |
| :--- | :--- |
| Dependency edge | Adds no edge to `depends_on` |
| Snapshot timing | Reads the recorded value from the start of the deployment |
| Placement | Permitted only in contributions, never in base `config` |
| Target validation | Target resource must be declared in the manifest |

`missing_outputs` rejects any `$$state` reference found in a parameter's base value. If a target resource is replaced during the same deployment, the state reference continues to resolve to the pre-replacement value. In resource kinds, `Kind.is_stable(field)` marks non-hidden `primary`, `secondary`, `fixed`, `names`, and `stable` fields as stable across updates.

## Contributions and merging

Providers and applications add to existing resources through `Infra.contribute` and `Infra.append` using `Placement`:

```blood [blood/packages/notation/infra.blood]
@derive(Copy)
pub enum Placement {
    Config
    Separate
    Together
}
```

```blood [blood/packages/notation/manifest.blood]
@derive(std.Json)
pub struct Collected {
    @std.Json(omit_empty)
    pub base: Option<std.json.Value> = .None
    pub parts: Vec<std.json.Value> = []
    @std.Json(omit_empty)
    pub together: Option<std.json.Value> = .None
}
```

Only built-in collected parameters and custom-provider resources accumulate separate parts in `Collected`:

| Resource kind | Collected parameters |
| :--- | :--- |
| `cloudflare/workers/WorkerScript` | `Bindings`, `TailConsumers`, `DurableObjectTransferSources` |
| `cloudflare/kv/KVJsonValue` | `Value` |
| `aws/lambda/LambdaFunction` | `Environment` |
| `aws/lambda/LambdaRolePolicy` | `PolicyDocument` |

For Worker scripts, duplicate binding names or overlaps between `Bindings` and `Secrets` fail validation.

### Merging and conflict detection

`notation.merge(value, more, join_lists)` recursively merges JSON objects by key. `joins_lists(param)` returns `false` for `Value` and `Environment`, so lists in those parameters replace rather than concatenate; all other collected lists concatenate.

For non-collected parameters, `notation.conflict(before, value, join_lists)` rejects differing scalar or unjoined list values at any nested path, while ignoring `$$unknown` placeholders. Numeric equality uses `notation.same`, which treats integer and floating-point JSON numbers as equal inside JavaScript's safe range.

### Deterministic ordering and cycles

Before emitting the manifest, `arrange` folds `together` into `parts` and sorts `parts` by the encoded output of `canonical_input`. Object keys are sorted alphabetically and reference markers normalize to deterministic strings (`<output id.name>`, `<map of ...>`, `<all of ...>`), so import order does not cause spurious diffs.

`add_dependencies` tracks `fixed_dependencies` separately from `depends_on` when `collected` is non-empty. Keeping base-config edges separate allows deploy to omit cycle-closing contributions on an initial create and apply them on update. After Durable Object namespace resolution modifies bindings, `notation.relink` recomputes both edge lists from `fixed_dependencies`.

## Plans and unknown values

When planning cannot yet resolve an output, the engine encodes it as `{"$unknown":"after-apply"}` (`$$unknown` internally). Plan-time parameter checks skip fields containing `$$unknown` or `~physicalName` and re-run them once deploy resolves concrete values. See [Outputs and Contributions](../core/outputs-and-contributions.md) for wiring patterns.
