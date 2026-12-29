# Planner

Notation Deploy plans every change through `make_plan()` in `blood/packages/cli/plan.blood`. The function compares the manifest against stored deployment records, runs both for preview plans and again under the deployment lock before writes, and returns a `Plan` report rather than a list of commands to replay.

```mermaid [planner pipeline]
flowchart TD
  PREP["Cloud.prepare() + check_records()"] --> SNAP["snapshot() + check_overrides()"]
  SNAP --> PRE["prefetch_sources() (preview only)"]
  PRE --> ORD["ordered_units() + steps()"]
  ORD --> LOOP["Resolve, compare, drift-check, record_use()"]
  LOOP --> DISP["display_order() + plan_retired()"]
  DISP --> ROT["plan_rotations()"]
  ROT --> SWEEP["sweep() (orphans + retired)"]
```

Preview plans pass `applying: false` and run drift detection and source prefetching. Pre-write plans under the lock pass `applying: true` and skip remote drift reads and preview prefetching because the apply phase handles reads and credential loads directly.

## Graph ordering and cycles

`levels()` in `blood/packages/cli/cycles.blood` runs Kahn's algorithm over `Link` edges, rejecting duplicate resource IDs and collecting any nodes that cannot be placed into `remaining`. When `levels()` leaves no remaining nodes, `deploy_units()` emits single-member units in topological order.

When dependencies form a loop, `components()` runs an iterative Tarjan strongly connected component search using explicit visit, low-link, and index stacks. Each component is sorted back into input order, collapsed into a supernode graph, and ordered by `in_order()`. For non-destroy runs, `resolve_cycle()` breaks each loop by selecting placeholder members until no strongly connected loop remains:

- **Placeholder eligibility** – `can_start()` requires at least one dependency on a peer that is absent from `fixed_dependencies`. Native builds allow `cloudflare/workers/WorkerScript` and `aws/lambda/LambdaFunction`; graph providers delegate the check to `ProviderPlaceholder`.
- **Delete-blocker check** – `check_cycle()` builds a blocking graph across cycle members using `kind.blocks`. A placeholder may not block deletion of a peer over a non-fixed edge, and any cycle inside the blocking graph rejects the plan.
- **Stable peer reads** – `check_cycle()` verifies that any peer reference targeting a placeholder output names a field for which `stable_output()` is true, because a second-pass update may change unstable outputs.

After `deploy_units()` returns, `ordered_units()` in `blood/packages/cli/replacements.blood` inspects `cascades()` and adds ordering edges so a dependent whose old record blocks deletion of a replaced dependency runs ahead of that replacement when neither unit already reaches the other.

```blood [blood/packages/cli/cycles.blood]
priv fn steps(wanted: notation.Manifest, records: Vec<Record>) -> Vec<Step> needs { Cloud } fails { PlanError } {
    let out: Vec<Step> = []
    for unit in ordered_units(wanted, cascades(records, wanted))? {
        for id in unit.members {
            out.push(Step { id: id.clone(), unit: unit.clone() })
        }
        for id in unit.placeholders {
            out.push(Step { id: id.clone(), unit: unit.clone(), full: true })
        }
    }
    out
}
```

`replan_index()` triggers a placeholder's `full: true` step only when the placeholder decided `Noop` or `Update` and another member of the cycle produced a non-`Noop` decision.

## Parallel reads

For a live plan with native providers and static references, `batch_end()` groups up to ten consecutive independent steps. A cycle runs one step at a time. A dependency or direct output reference to a member of the current batch starts a new batch.

Each `read_step()` sees the results of earlier batches. Once all reads finish, `check_batch()` reports failures in step order. If they all succeed, `finish_step()` updates the graph in that same order. The plan that runs under the deployment lock before writes is sequential.

## Parameter resolution and comparison

A preview reads up to `--concurrency` consecutive steps at the same time. `batch_end()` ends a batch before a step that depends on another step in it, and `finish_step()` runs in the order of the steps. In a TypeScript app, a params function can also read an output that the resource doesn't declare. The engine sends the earlier steps of the batch as `evaluation.unfinished`, and the request fails if the params read one of them. `make_plan()` then reads that step again after the steps before it, so the plan is the same as without batches.

Before stepping through units, `make_plan()` populates `known` with `planning_instance()` for every record whose `last_operation` is not `Creating`. When `needs_read` is true, `planning_instance()` sets non-key stable outputs, changing outputs, and absent updatable or fixed params to `{"$$unknown": "after-apply"}`.

For each step, `resolve_params()` substitutes `$$state` references from the pre-deploy `Evaluation` snapshot, `$$output` and `$$credential` references from `known`, and evaluates `$$derived` and `$$text` expressions. Unresolved references produce the unknown marker. When `apply` is false, an unknown `CodeFilePath` on a `WorkerScript` marks `MainModule` unknown, and an unknown `QueueId` on an `R2EventNotification` marks `AccountId`, `BucketName`, and `Jurisdiction` unknown.

`compare()` in `decide.blood` diffs `record.params` against desired params using `add_diff()` in `blood/packages/cli/diff.blood`, which tracks `added`, `deleted`, and `updated` entries recursively across maps and lists. Fields in `kind.hidden` and generated names absent from code are skipped. Any field listed in `record.pending_update.fields` is treated as unknown so the next run always reconciles it. Changes to `primary`, `secondary`, `fixed`, or any field on a resource with an empty `updatable` list populate `replace_fields`.

| Decision | Condition |
| :--- | :--- |
| `Create` | No state record exists or an unfinished creating record cannot be replaced on takeover |
| `Update` | Mutable fields differ and no replacement field is present |
| `Replace` | Fixed or key fields differ, `--replace` is set, or a replaced dependency forces deletion |
| `DriftUpdate` | Desired params match or may stay unchanged, and live read differs in mutable fields |
| `DriftReplace` | Live read differs in replacement-forcing fields |
| `DriftRecreate` | Live read reports the resource absent |
| `DeleteOrphan` | Record is absent from code and its type is registered |
| `KeepOrphan` | Record is absent from code and it or a dependent has an unregistered type |
| `DeleteRetired` | A retired instance does not share the live instance's key |
| `Noop` | Record, defaults, and live read match with no pending update |

`decide()` handles drift detection on preview runs. If `compare()` returns `Update` on a non-placeholder resource, `decide()` substitutes recorded values for every unknown changed field; if the settled comparison yields `Noop`, it performs a live read anyway:

```blood [blood/packages/cli/decide.blood]
let settled = params.clone()
if change.decision == .Update && !placeholder {
    for name in change.names {
        if !has_unknown(params.get_cloned(name) ?? .Null) {
            return change
        }
        if record.params.get_cloned(name) is .Some(value) {
            settled.insert(name.clone(), move value)
        } else {
            let _ = settled.remove(name)
        }
    }
    if compare(kind, record, settled, false).decision != .Noop {
        return change
    }
}
```

When comparing a live read against desired params, `decide()` strips nested `null` values with `without_nulls()` and inspects only fields present in `settled` or `kind.defaults`. If drift appears alongside a conditional `Update`, `decide()` merges both diffs and marks every drift `ReplaceField` with `known: false`.

After deciding a node, `make_plan()` updates `known` so later nodes see accurate pending outputs:

| Decision outcome | Effect on known outputs |
| :--- | :--- |
| Create or replace | Removes the resource so dependents read unknown values |
| Drift recreate | Keeps stable fields when readable and marks changing, updatable, and credential outputs unknown |
| Update | Keeps stable outputs and credential markers while marking updatable and changing outputs unknown |

On non-readable resources, updates retain desired params because no follow-up read normalizes them.

## Cascades, overrides, and orphan sweep

Replacement ordering sets `CreateFirst` when `kind.names` is non-empty, or when `kind.create_first` is true and a param forces the replace. It sets `DeleteFirst` otherwise, also for a `create_first` type when only `--replace` asks for the replace, as the replacement then has the same key. `blockers()` in `blood/packages/cli/replacements.blood` traverses `UseGraph` across both live and retired edges using `kind.blocks`. It sorts blocking dependents in deletion order via `in_order()`, fails before any delete if the blocking order forms a cycle, and marks entries reachable only through retired instances with `retired_only: true`.

When a `DeleteFirst` replacement has a known `replace_fields` entry, `make_plan()` marks it `certain` and records non-retired blocking dependents in `removed`, refusing the plan if a dependent in code was already applied earlier. Possible replacements with only unknown `replace_fields` propagate cautiously without failing the plan until apply resolves real values. Any dependent pulled into a cascade is forced to `DeleteFirst`.

`check_change()` and `check_cascade()` guard against destructive changes:

- **Loss protection** – Refuses `kind.protect` replacements unless `--replace` and `--override-loss-protection` both name the resource, and blocks `AccountId` moves unconditionally.
- **Artifacts repositories** – Refuses implicit cascade deletion of `cloudflare/artifacts/ArtifactsRepository` even when another resource such as its namespace is replaced.
- **Provider-specific checks** – Blocks removing a token from `cloudflare/r2/R2Catalog`, changing network mode in place on `cloudflare/containers/ContainerApplication`, or dropping Durable Object namespaces in `check_namespace_loss()`.

`check_overrides()` in `blood/packages/cli/overrides.blood` validates `--replace`, `--override-loss-protection`, and `--credential` against current records under the lock. `instance_hash()` takes the first 8 hex characters of the SHA-256 digest of `[deployment, [[key, value], ...]]` across `primary_fields(kind)`. Applying `--replace` or `--credential` requires matching hashes so a stale plan cannot replace a newly recreated instance.

After the main loop, `display_order()` emits nodes in declaration dependency order, inserts `DeleteRetired` entries ahead of `DeleteFirst` replacements, and populates `broken_dependents` when `kind.delete_takes_dependents` is true. `plan_rotations()` then marks rotated credentials across all affected consumers (see [Credentials in the engine](./secrets-engine.md)), and `sweep()` appends `DeleteOrphan`, `KeepOrphan`, and remaining `DeleteRetired` entries.
