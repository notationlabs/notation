# Plan Schema

`notation plan --json` prints one `plan.resource` event for each node of the plan, followed by `plan.finished` with the result, the time in `createdAt` and the counts by decision. If the managed store is missing, `missingStore` names it.

## Inspecting a plan

```sh [Terminal]
notation plan --live --json > shop-plan.ndjson
jq 'select(.event == "plan.resource" and .type == "aws/sqs/Queue") | {id, decision, dependsOn}' shop-plan.ndjson
```

Keep events in order when inspecting cleanup. A retired instance and its replacement share an ID.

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
pub struct ParamChange {
    pub field: str
    pub before_from: str
    @std.Json(omit_empty)
    pub before: Option<std.json.Value> = .None
    @std.Json(omit_empty)
    pub after: Option<std.json.Value> = .None
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct PlanNode {
    pub changes: Vec<ParamChange> = []
    @std.Json(omit_empty)
    pub group: Option<notation.GroupId> = .None
    @std.Json(omit_empty)
    pub deletes: Option<std.json.Value> = .None
    @std.Json(omit_empty)
    pub ignored_drift: Vec<str> = []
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

/// What deploy will do, in the order it will do it.
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Plan {
    pub created_at: str
    pub nodes: Vec<PlanNode>
    pub urls: Map<str, Vec<str>> = Map.new()
    @std.Json(omit_empty)
    pub missing_store: str = ""
}
```

`Plan.createdAt` is an RFC 3339 timestamp. `Plan.urls` contains saved public URLs by resource ID. `Plan.nodes` orders declared resources in display dependency order, places `delete-retired` nodes before any `delete-first` replacement of the same resource, and appends remaining `delete-retired`, `delete-orphan`, and `keep-orphan` nodes in deletion sweep order.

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
| `id` | Full ID such as `aws:sqs-queue:orders` |
| `group` | The construct that owns several resources, such as a Lambda function and its role |
| `changes` | One entry per changed field in schema order. A nested `field` uses dots. Missing `before` or `after` means the field was unset on that side. `beforeFrom` is `cloud` for drift and `state` otherwise |
| `deletes` | Name of the data that a deletion loses, such as `messages`, or `false` if it loses none |
| `ignoredDrift` | Recently updated fields for which the provider still returns the previous value |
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
| `params` | Resolved parameters. Secrets appear as `{"$hidden":true}` and values known only after deploy as `{"$unknown":"after-apply"}` |
| `dependsOn` | Sorted, deduplicated dependency IDs |

Field rules and defaults:

- **Shared retired IDs** – `delete-retired` nodes carry the owning resource's `id` and persisted `params`.
- **Replace fields** – Parameter-triggered entries carry `{ "name": "<field>", "known": true \| false }`; `--replace` entries carry `{ "requested": true, "known": true }`. Cascade-only replacements omit `replaceFields`.
- **Replace order** – Defaults to `create-first` when the resource type defines a generated name rule, or sets `create_first` and a param forces the replace, and `delete-first` otherwise or when forced by `replacedDependency`.
- **Instance hashes** – Omitted on `creating` records, orphans, and retired instances.
- **Secrets** – A plan never has the value of a credential or of a sensitive field. Any other field is shown, so check that your provider class declares its sensitive fields before you share a plan.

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
