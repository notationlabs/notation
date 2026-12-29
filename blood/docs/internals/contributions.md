# Contributions

Notation Deploy lets both a resource declaration and the services a function needs write into the same parameter. Storing each input separately preserves provenance until reference resolution, enables deterministic merging regardless of declaration order, and lets the cycle planner omit cycle-closing parts on a placeholder pass.

## Collection and merge pipeline

`contribute_to()` collects inputs during declaration, `arrange()` computes the merged manifest parameter, and `resolve_params()` re-runs merging against concrete values:

```mermaid [Contribution lifecycle]
flowchart TD
  CALL["contribute_to(id, param, value, placement)"] --> CHK{"Collected field?"}
  CHK -- "no" --> PLAIN["conflict() + merge() into params"]
  CHK -- "yes" --> BUCKET["Store in Collected (base / parts / together)"]
  BUCKET --> ARR["arrange(): fold together, sort parts, merge onto base"]
  ARR --> RES["resolve_params(): skip excluded peers, resolve each part"]
  RES --> FINAL["Re-check conflict() and merge() concrete values"]
```

## Placement and collected storage

`Collected` in `blood/packages/notation/manifest.blood` separates the original configuration from contributed additions:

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

`contribute_to()` in `blood/packages/notation/infra.blood` routes each value according to its `Placement`:

| Placement | Storage target |
| :--- | :--- |
| `.Config` | Merged into `field.base` |
| `.Separate` | Appended as an independent item in `field.parts` |
| `.Together` | Merged into `field.together` as one atomic unit |

A field is treated as collected when `resource.provider` is non-empty or when `collects(kind, param)` matches a built-in collector:

| Resource kind | Collected parameters |
| :--- | :--- |
| `cloudflare/workers/WorkerScript` | `Bindings`, `TailConsumers`, `DurableObjectTransferSources` |
| `cloudflare/kv/KVJsonValue` | `Value` |
| `aws/lambda/LambdaFunction` | `Environment` |
| `aws/lambda/LambdaRolePolicy` | `PolicyDocument` |

For non-collected fields, `contribute_to()` checks `conflict()` immediately and merges directly into `resource.params`. For `cloudflare/workers/WorkerScript`, contributing `Secrets` also rejects duplicate secret names already present on the resource.

## Merge and conflict rules

`merge(value, more, join_lists)` and `conflict(value, more, join_lists)` in `blood/packages/notation/value.blood` combine JSON values recursively:

- Objects merge member by member; conflicting nested keys report dotted paths such as `Variables.orders`.
- Lists concatenate when `join_lists` is `true`, and replace or conflict as whole values when `join_lists` is `false`.
- Subtrees containing `$unknown` skip conflict detection until resolution supplies concrete values.
- Numbers compare through `same()`, treating floats and equivalent integers within JavaScript's safe integer range as equal.

`joins_lists(param)` returns `false` only for `"Value"` and `"Environment"`. Policy statement arrays and Worker binding arrays concatenate, while KV JSON values and Lambda environment lists are compared and replaced as whole values.

## Canonical ordering

`arrange()` in `blood/packages/notation/infra.blood` produces a reproducible parameter value independent of declaration order:

1. If `inputs.together` is set, push the grouped value into `inputs.parts` and clear `inputs.together`.
2. Sort `inputs.parts` lexicographically by `canonical_input(part).encode()`.
3. Start from `inputs.base` and merge each sorted part in order with `append_to()`.
4. Write the merged result into `resource.params` while retaining `resource.collected`.

`canonical_input()` in `blood/packages/notation/value.blood` sorts object keys recursively and replaces references with deterministic placeholder strings while preserving element order inside each individual contribution:

| Input token | Canonical string |
| :--- | :--- |
| Output, state, or credential ref | `<output <resource>.<name>>` |
| Derived map with index | `<map of <argument>>` |
| Derived all without index | `<all of <arg1>, <arg2>, ...>` |
| Joined text | Joined literal and canonicalized part strings |

This encoding matches `toCanonicalOutputRefs()` and `sortContributions()` in `@notation/resource`, so switching between the Blood and TypeScript engines keeps policy and binding order stable.

## Resolution and cycle deferral

Two distinct references can resolve to different values at the same path, so `resolve_params()` in `blood/packages/cli/params.blood` re-evaluates `inputs.base` and each entry in `inputs.parts` individually instead of reading the pre-merged `resource.params`:

- `inputs.base` resolves first and records into `Inputs.config`.
- During a cycle placeholder pass where `evaluation.exclude` is non-empty, `resolve_params()` skips any part referencing an excluded peer unless the reference targets `resource.id` and `physical_field(resource.kind)`.
- Each remaining part resolves, checks `conflict(before, added, join)`, and merges via `merge(previous, added, join)`.

Skipping a part on the placeholder pass leaves `resource.collected` intact, so the second pass evaluates the full contribution set once peers have deployed outputs. When handing a manifest to installed TypeScript providers, `provider_graph()` in `blood/packages/cli/config.blood` strips `parts` back to `inputs.base` so the TypeScript classes run their own `collect` hooks on both passes.
