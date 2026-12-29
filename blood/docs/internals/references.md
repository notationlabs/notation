# References

Notation Deploy encodes cross-resource outputs, credentials, prior-state snapshots, joined strings, and lazy computations as JSON marker objects. Graph collection and dependency sorting can then traverse parameters before any cloud call runs.

In Blood source strings, `$$` escapes a literal `$` because `$` introduces string interpolation. A struct annotation such as `@std.Json(rename: "$$output")` in `blood/packages/notation/value.blood` therefore serializes on the wire as `"$output"`.

## Wire markers

Every reference and deferred value serializes to a single-key JSON object:

| Wire marker | Purpose |
| :--- | :--- |
| `$output` | Output of a dependency produced during deploy |
| `$credential` | Secret produced by a credential source or resource |
| `$state` | Immutable output read from the initial state snapshot |
| `$text` | Concatenated parts resolving to a single string |
| `$derived` | Lazy `notation.all` tuple or `map` callback |
| `$unknown` | Placeholder value `{"$unknown":"after-apply"}` during planning |
| `~physicalName` | Temporary placeholder for a resource's own generated name |

`notation.optional_output()` adds `optional: true` to `$output`. A `$derived` marker omits `index` for `notation.all` and includes a sequential `index` for `.map()` callbacks.

## Resolution flow

`resolve()` in `blood/packages/cli/params.blood` evaluates each marker against known instances, the prior-state snapshot, and the compiled declaration binary:

```mermaid [Reference resolution flow]
sequenceDiagram
  participant PLAN as resolve()
  participant SNAP as recorded_outputs
  participant CLOUD as Cloud.output()
  participant APP as Declaration binary
  PLAN->>SNAP: $state lookup via previous_output()
  SNAP-->>PLAN: Value, null, or $unknown
  PLAN->>CLOUD: $output / $credential lookup in known
  CLOUD-->>PLAN: Value, omitted, or $unknown
  opt $derived with index and concrete input
    PLAN->>APP: stdin CheckInput (NOTATION_CHECK=1)
    APP-->>PLAN: CheckResult JSON with computed value
  end
```

`references(value, state)` in `blood/packages/notation/value.blood` walks arrays and objects recursively using one flag to separate runtime dependencies from snapshot reads. Passing `state: false` collects `$output` and `$credential` tokens while skipping `$state`; passing `state: true` collects only `$state`.

## Current outputs and optional fields

When `resolve()` encounters `$output` or `$credential`, it checks three cases in order:

1. If the target matches `resource.id` and `notation.physical_field(resource.kind)`, return `{"~physicalName": field}`.
2. If the target exists in `known`, call `Cloud.output(instance, name)`. When absent and `optional` is `true`, return `.Null` while evaluating inside `$derived` or omit the field otherwise.
3. Otherwise return `{"$unknown":"after-apply"}`.

During planning, `planning_instance()` in `blood/packages/cli/plan.blood` keeps keys and stable fields on a record whose `needs_read` flag is set, while inserting `$unknown` for missing `updatable`, `fixed`, `changing`, and non-key `stable` fields. After an interrupted delete, `pending_delete` takes precedence. The planner treats even the provider-assigned key as unknown because deploy may have to recreate the instance.

For native `cloudflare/r2/R2EventNotification`, `resolve_params()` sets `AccountId`, `BucketName`, and `Jurisdiction` to `$unknown` while `QueueId` is unknown. For `cloudflare/workers/WorkerScript`, it marks `MainModule` unknown during plan when `CodeFilePath` is unknown.

## Derived values and map replay

`blood/packages/notation/derived.blood` keeps callback bodies inside the compiled declaration binary instead of serializing code into the manifest. `notation.all()` requires every element to encode as `$output`, `$derived`, or `$text` and stores the list without an `index`. Calling `.map()` records the input expression and a sequential `index` assigned by `Infra.mapping()`.

When `resolve()` evaluates a `$derived` marker whose resolved input contains no `$unknown`:

- It rejects any nested `$credential` or `~physicalName` marker in the resolved input.
- For `notation.all()` without `index`, it returns the resolved list directly.
- For `.map()` with `index`, `ask_check()` spawns the declaration executable with `NOTATION_CHECK=1` and the active stage, passing `CheckInput` on `stdin`.

Inside the replayed executable, `Infra.mapping()` matches the sequential `index` and verifies `same(target.input, input)` so non-deterministic declaration ordering fails immediately. `mapped()` decodes the argument as `T`, runs the callback, and calls `holds_reference()` to reject any marker returned inside the result. `invalid_derivation()` rejects `$state` or `$credential` anywhere inside `$text` or `$derived`.

For TypeScript providers, `packages/cli/src/blood.ts` reconstructs the same `all` and `map` expressions using `@notation/resource` and calls the compiled declaration executable synchronously when evaluating callbacks. Callbacks should remain fast and side-effect free.

## Prior-state snapshots

`snapshot()` in `blood/packages/cli/recorded.blood` builds the `Evaluation.recorded_outputs` map for every resource flagged with `state_target` or referenced by `$state`. Each target must exist in `wanted.resources` and pass `stable_output()` (`Kind.is_stable()`).

| Target state | Snapshot entry |
| :--- | :--- |
| No record or `last_operation == .Creating` | `null` |
| Completed read | `{"outputs": { ... }}` |
| `needs_read` or `pending_delete` is `true` | `{"unread": "<reason>"}` |

A target can depend on its reader, so `deploy_locked()` calls `finish_state_reads()` before walking the graph. A failed read leaves the entry `unread` and blocks only consumers of that entry; an error with `stop: true` aborts the deployment because access to the state store was lost.

`previous_output()` returns `$unknown` for an `unread` entry during planning and fails during apply. Replacements leave the initial snapshot untouched for the duration of the deploy.

## Own-name markers and durable escaping

A self-reference to a resource's own generated name resolves to `{"~physicalName": field}` rather than introducing a cycle. After `assign_names()` selects concrete names, `fill_names()` in `blood/packages/cli/recorded.blood` replaces every `~physicalName` marker recursively across objects and lists, substituting `$unknown` if the field is still absent.

Blood keeps the tagged params and outputs of custom TypeScript providers between calls. A class can distinguish an absent property from a property set to `undefined`. Built-in providers treat undefined optional settings as absent.

The helpers in `blood/packages/cli/durable.blood` convert values at each boundary.

| Helper | Transformation |
| :--- | :--- |
| `literal()` | Wraps objects containing literal `$type` as `{"$type":"object","value":...}` |
| `plain()` | Unwraps literal `$type` objects, omits undefined properties and writes undefined array entries as `null` for native providers and plan JSON |
| `from_durable()` | Drops members tagged with `{"$type":"undefined"}` |
| `to_durable()` | Sorts object keys recursively for canonical SQLite storage |

Credentials follow a separate loading and rotation path documented in [Secrets Engine](./secrets-engine.md). Ordinary references never turn a credential marker into plaintext in state.
