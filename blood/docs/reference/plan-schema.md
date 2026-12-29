# Plan Schema

`notation plan --json` prints a `Plan` JSON object describing every planned resource action in reconciliation order. The native Blood CLI for Notation Deploy uses the exact camelCase wire schema of TypeScript's `@notation/reconciler`.

## Inspecting a plan

Write the plan output to a file and project the fields you need:

```sh [Terminal]
notation plan --json > shop-plan.json
node -e 'for (const n of require("./shop-plan.json").nodes) if (n.type === "aws/sqs/Queue") console.log(n.id, n.decision, n.dependsOn)'
```

Keep `nodes` as an array when inspecting cleanup steps. Retired instances share the same `id` as their live replacement, so indexing `nodes` into a map keyed only by `id` drops entries.

## Core types

The Blood planner defines `Plan`, `PlanNode`, `Decision`, `ReplaceOrder`, `ReplaceField`, `Diff`, and `PlanError` in `blood/packages/cli/`:

```blood [blood/packages/cli/plan.blood]
@derive(std.Json, Copy, Eq)
@std.Json(rename_all: "kebab-case")
pub enum Decision {
    Create
    Update
    Replace
    DriftUpdate
    DriftReplace
    DriftRecreate
    DeleteOrphan
    KeepOrphan
    DeleteRetired
    Noop
}

@derive(std.Json, Copy, Eq)
@std.Json(rename_all: "kebab-case")
pub enum ReplaceOrder {
    CreateFirst
    DeleteFirst
}

@derive(std.Json)
pub struct ReplaceField {
    @std.Json(omit_empty)
    pub name: str = ""
    @std.Json(omit_empty)
    pub requested: Option<bool> = .None
    pub known: bool
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct PlanNode {
    pub id: str
    @std.Json(rename: "type")
    pub kind: str
    pub decision: Decision
    @std.Json(omit_empty)
    pub diff: Option<Diff>
    @std.Json(omit_empty)
    pub replace_fields: Vec<ReplaceField>
    @std.Json(omit_empty)
    pub replace_order: Option<ReplaceOrder>
    @std.Json(omit_empty)
    pub instance_hash: Option<str> = .None
    @std.Json(omit_empty)
    pub may_take_over: Option<bool> = .None
    @std.Json(omit_empty)
    pub retired_at: Option<str> = .None
    @std.Json(omit_empty)
    pub retired_index: Option<u64> = .None
    @std.Json(omit_empty)
    pub replaced_dependency: Option<str> = .None
    @std.Json(omit_empty)
    pub broken_dependents: Vec<str> = []
    @std.Json(omit_empty)
    pub cycle: Option<Vec<str>> = .None
    @std.Json(omit_empty)
    pub placeholder: Option<bool> = .None
    @std.Json(omit_empty)
    pub rotates: Vec<str> = []
    pub params: Map<str, std.json.Value>
    pub depends_on: Vec<str>
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Plan {
    pub created_at: str
    pub nodes: Vec<PlanNode>
}
```

`Plan.createdAt` is an RFC 3339 timestamp. `Plan.nodes` orders declared resources in display dependency order, places `delete-retired` nodes before any `delete-first` replacement of the same resource, and appends remaining `delete-retired`, `delete-orphan`, and `keep-orphan` nodes in deletion sweep order.

On `Decision`, helper methods `replaces()` match `.Replace` and `.DriftReplace`, and `updates()` match `.Update` and `.DriftUpdate`.

## Plan decisions

Every `PlanNode` carries one of ten kebab-case `decision` values:

| Decision | Description |
| :--- | :--- |
| `create` | Resource has no completed state record |
| `update` | Desired parameters differ from state on updatable fields only |
| `replace` | Fixed parameter change, missing update handler, `--replace`, or cascade forces recreation |
| `drift-update` | Desired parameters match state, but remote read returned drifted updatable fields |
| `drift-replace` | Remote read detected drift on a replacement-forcing field |
| `drift-recreate` | State holds a record, but remote read reported the resource absent |
| `delete-orphan` | Recorded resource is no longer declared in code |
| `keep-orphan` | Orphan or one of its dependents lacks a registered provider |
| `delete-retired` | Superseded instance left by a prior `create-first` replacement |
| `noop` | Desired parameters and remote state match |

When a resource has an unfinished `creating` record, `mayTakeOver` is set to `true`. If a replacement-forcing parameter changed since the unfinished create and recovery lookup is possible, the node uses `replace` with `known: false` on each changed replace field; otherwise it uses `create`.

## Plan node fields

Optional fields are omitted from JSON when empty or `.None`:

| Field | Description |
| :--- | :--- |
| `id` | Resource ID from code or persisted state |
| `type` | Three-segment resource type identifier |
| `decision` | Planned reconciliation action |
| `diff` | Added, deleted, and updated comparable parameters |
| `replaceFields` | Triggering fields for `replace` and `drift-replace` nodes |
| `replaceOrder` | Replacement sequence as `create-first` or `delete-first` |
| `instanceHash` | Eight lowercase hex characters identifying a completed instance |
| `mayTakeOver` | Marks recovery of an unfinished `creating` record |
| `retiredAt` | RFC 3339 timestamp when a `create-first` replacement retired the instance |
| `retiredIndex` | Zero-based index in the record's `retired` array |
| `replacedDependency` | Upstream dependency ID forcing a `delete-first` cascade |
| `brokenDependents` | Sorted IDs of declared dependents left in place during replacement |
| `cycle` | IDs of the other members in the same dependency cycle |
| `placeholder` | Marks a cycle placeholder created before cross-cycle contributions |
| `rotates` | Credential names receiving new values on a kept resource |
| `params` | Resolved parameters with post-apply unknowns marked explicitly |
| `dependsOn` | Sorted, deduplicated dependency IDs |

Field rules and defaults:

- **Shared retired IDs** – `delete-retired` nodes carry the owning resource's `id` and persisted `params`.
- **Replace fields** – Parameter-triggered entries carry `{ "name": "<field>", "known": true \| false }`; `--replace` entries carry `{ "requested": true, "known": true }`. Cascade-only replacements omit `replaceFields`.
- **Replace order** – Defaults to `create-first` when the resource type defines a generated name rule, or sets `create_first` and a param forces the replace, and `delete-first` otherwise or when forced by `replacedDependency`.
- **Instance hashes** – Omitted on `creating` records, orphans, and retired instances.
- **Credential references** – Credential values are never placed in a plan. Plain sensitive inputs can still appear in `params`, so review JSON plans before sharing them.

## Diff structure

`Diff` stores parameter differences at leaf level across `added`, `deleted`, and `updated` maps:

```blood [blood/packages/cli/diff.blood]
@derive(std.Json)
pub struct Diff {
    pub added: Map<str, std.json.Value> = Map.new()
    pub deleted: Map<str, std.json.Value> = Map.new()
    pub updated: Map<str, std.json.Value> = Map.new()
}
```

Nested objects compare by key, lists compare by stringified zero-based index, and deleted entries record `null` in `deleted`. Providers still receive the full changed parameter during `update`, not a partial nested object.

When comparing drift reads against desired parameters, Deploy strips `null` object members recursively before running `compare()` so unset remote fields match omitted optional parameters.

For TypeScript apps, JSON omits properties set to `undefined` and uses `null` for undefined array entries. A literal object with a `$type` property keeps its original shape. The provider still receives explicit `undefined` values.

## Post-apply unknowns

Values known only after upstream operations finish appear at their exact path as the marker object `{ "$unknown": "after-apply" }`:

| Source | Behavior |
| :--- | :--- |
| Uncreated or replaced dependency | Outputs and credentials of dependencies without stable recorded values resolve to unknown |
| Interrupted delete | The provider-assigned key and computed outputs can change if deploy recreates the instance |
| Updated dependency | Fields in `changing`, `updatable`, and non-key `stable` outputs pending read-back become unknown |
| Generated physical names | Every generated name parameter on a `create` or `replace` node becomes unknown |
| Pending Worker entrypoint | `MainModule` on a `WorkerScript` becomes unknown when `CodeFilePath` is unknown |
| Pending R2 notification queue | `AccountId`, `BucketName`, and `Jurisdiction` become unknown while `QueueId` is unknown |

When an unknown value lands in a replacement-forcing parameter, `replaceFields` sets `known: false`. On a `drift-replace` node, `known: false` means Deploy replaces the resource only if the unknown parameters resolve to their recorded values. Otherwise it applies the parameter update.

When a credential source's parameters contain `{ "$unknown": "after-apply" }` (or during apply planning), the planner skips reading the source and emits `create` for a new record or `update` for an existing record.

## Cascade constraints

Only `delete-first` replacements cascade to dependents. `create-first` replacements retire the previous instance and delete it after dependents have moved.

- **Blocking edges** – A dependent cascades only when its resource type lists the dependency's `type` in `blocks` (credential sources never block deletion).
- **Forced order** – Cascaded dependents become `decision: "replace"` with `replaceOrder: "delete-first"` and carry `replacedDependency`, overriding generated-name or `create_first` defaults.
- **Broken dependents** – When a replaced resource has `delete_takes_dependents` set, non-cascaded declared dependents that reference it are recorded in sorted order in `brokenDependents`.
- **Retired-only blockers** – Retired instances that still reference a replaced dependency are deleted before the dependency without forcing replacement of the live dependent.

## Cycle placeholder constraints

Strongly connected dependency cycles are broken greedily in input order using Tarjan's algorithm. A cycle member can serve as a placeholder (`placeholder: true`) only when it satisfies all three checks:

- **Contribution-only loop edges** – At least one edge to a cycle peer comes from a collected contribution rather than `fixed_dependencies`.
- **Placeholder eligibility** – For native Blood providers, only `cloudflare/workers/WorkerScript` and `aws/lambda/LambdaFunction` qualify. External TypeScript providers are queried via the `placeholder` provider RPC operation.
- **Deletion and output safety** – A placeholder must not block deletion of a peer via a contribution edge, and peers may only reference outputs that remain stable across updates.

If no member qualifies, planning fails with a `PlanError`. After all cycle peers are created, the planner runs a second pass for each placeholder to apply the omitted cross-cycle contributions. When comparing plans across engines, compare node decisions, parameters, and dependencies rather than `createdAt`.
