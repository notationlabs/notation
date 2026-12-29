# Durable execution

Notation Deploy runs durable workflows in the TypeScript engine, while the native Blood engine schedules resource operations directly and checkpoints recovery state into the same resource records. When switching between engines, [State store](./state-store.md) is the shared recovery boundary.

```mermaid [deploy execution pipeline]
flowchart TD
  LOCK["with_lock(): State.lock()"] --> RENEW["fork maintain_lease()"]
  LOCK --> PLAN["make_plan(applying: true)"]
  PLAN --> SNAP["snapshot() + finish_state_reads()"]
  SNAP --> PRE["prefetch_sources()"]
  PRE --> GRAPH["ordered_units() + apply_jobs()"]
  GRAPH --> RUN["run_jobs(concurrency)"]
  RUN --> REF["refresh_consumers() (unless stopped)"]
  REF --> CLEAN["cleanup(State.records(), false)"]
  CLEAN --> UNLOCK["cancel renewal + State.unlock()"]
```

## Deployment lock and renewal

`deploy()` and `destroy()` in `blood/packages/cli/engine.blood` wrap execution in `with_lock()`:

```blood [blood/packages/cli/engine.blood]
@inline
priv fn with_lock(body: () -> () fails E) needs { State, std.tasks.Tasks } fails { EngineError, E } {
    let lease = State.lock()?
    defer State.unlock()
    scope {
        let timer = fork { maintain_lease(lease) }
        defer std.tasks.Task.cancel(move timer)
        body()?
    }
}
```

When `State.lock()` returns a renewal duration (15 seconds for SQLite and shared state), `with_lock()` spawns `maintain_lease()` inside a structured `scope`. The inner `defer` cancels and joins the renewal task before `State.unlock()` runs so a background tick can never race with lease release. If a heartbeat fails, `maintain_lease()` retries on the next tick.

`deploy_locked()` reads current records, replans with `applying: true` under the lock, captures the `~state` snapshot, completes unfinished reads for state-reference targets, prefetches independent credential sources, checks [replacement credentials](./secrets-engine.md), builds the job graph, and executes `run_jobs()`. After all apply jobs finish, `cleanup()` reads the updated [record cache](./state-store.md#state-service-and-record-format) so retired instances are deleted only after every dependent has switched away.

`destroy_locked()` skips planning, runs `Cloud.prepare()` and `check_records()`, and passes `destroying: true` to `cleanup()`.

## Job graph and serialization

`blood/packages/cli/jobs.blood` converts ordered units into `Job` entries carrying two distinct edge lists: `after` for execution order and `required` for failure propagation. `wait_for_job(job, before, blocks)` always records `before` in `after`, and adds `before` to `required` only when `blocks` is true.

| Constraint | Scheduling rule |
| :--- | :--- |
| Unit dependency | Blocking wait that marks downstream consumers blocked when a dependency unit fails |
| Token consumer chain | Non-blocking wait sequencing consumers of the same producer so rotations become visible |
| Bucket setting write | Non-blocking wait sequencing `BucketName` setting reads and writes for the same bucket |
| Workflow trigger write | Non-blocking wait sequencing `WorkflowsScriptTriggers` writes for the same `ScriptName` |
| Cascade write conflict | Wait sequencing two jobs touching the same record; blocks only if the earlier job owns it |
| Delete SCC loop | Non-blocking wait breaking cycles in `delete_jobs()` so refused deletes let peers proceed |

`SettingChanges.chain()` in `jobs.blood` tracks the last job that touched each literal string name for `BucketName` or `ScriptName`, covering current params, recorded params, and retired instances. When a name is computed rather than a literal string, `chain()` waits on every previously tracked job, clears `last`, and stores that job in `computed` so subsequent writes wait for it.

`apply_unit()` keeps a cycle unit together across both passes so resources outside the cycle never observe an incomplete placeholder:

1. **First pass** – For placeholder members, `first.exclude` contains all cycle members and `depends_on` is narrowed to `first_edges()`. Newly created placeholders are recorded in `created`.
2. **Queued rotations** – After each member finishes, any credential listed in `plan.nodes[].rotates` is issued through `obtain_token()`.
3. **Second pass** – Clears `first.exclude` and calls `apply()` with `full: true` and `just_created` set for placeholders created in the first pass.

## Bounded concurrency and outcomes

`run_jobs()` in `blood/packages/cli/scheduler.blood` creates an unbounded ready channel, validates that every `after` edge points to an earlier job index, seeds jobs with empty `after` lists, and spawns `min(limit, jobs.len())` worker tasks. Workers lock `Mutex<Schedule>` only while checking `required` outcomes before starting a job or publishing completion in `Schedule.finish()`. Slow provider calls never prevent unrelated dependents from starting.

| Outcome | Scheduler behavior |
| :--- | :--- |
| `Pending` | Initial state before a worker picks up the job |
| `Done` | Decrements downstream waiting counts and enqueues newly ready jobs |
| `Failed` | Releases non-blocking waiters and marks required dependents blocked |
| `Stopped` | Sets `state.stopped`, closes the ready channel, and stops all further work |
| `Blocked` | Skips execution when any required predecessor did not finish `Done` |

Provider errors and `PlanError` return `Failed`, allowing independent branches to finish. State-store failures and lost leases set `EngineError.stop` to true, returning `Stopped` so Deploy stops issuing cloud mutations it cannot record.

After workers drain without `stopped`, `refresh_consumers()` checks whether any credential producer holds a newer version than completed consumers recorded, and re-applies affected units with `detect_drift: false`. A failed or blocked unit can still have running resources. `renew_values()` tries to update their credentials in place, keeping the rest of each record. If the last read or delete is unresolved, the provider forbids the update or the update fails, deploy emits `reconciler.credential.not-renewed`. A failed refresh blocks its readers. A repair that would rotate another credential stops and asks for another deploy. When a replacement deletes a blocking dependent, its turn in the repair pass recreates it. `report_jobs()` raises `Stopped` immediately or joins all `Failed` and `Blocked` messages into one `EngineError`.

## State snapshots and single-resource apply

`snapshot()` in `blood/packages/cli/recorded.blood` builds the `Evaluation.recorded_outputs` map before jobs start so replacements remain invisible to `~state` references throughout the deploy. It permits only outputs for which `stable_output()` is true. `finish_state_reads()` resolves targets marked `needs_read` or `pending_delete` up front because a target can depend on its own reader. Read errors turn that target into an `unread` entry that fails only readers referencing it; store failures stop the entire run.

Each call to `apply()` in `engine.blood` reconciles one resource through a loop:

| Phase | Action |
| :--- | :--- |
| Resume and resolve | Runs `finish_read()` when `needs_read` or `pending_delete` is set, evaluates params, rejects `$$unknown`, and delegates sources |
| Validate and name | Checks params, preserves recorded names or generates `<prefix><app>--<stage>--<id>-<8 hex digits><ending>`, and calls `FrontEnd.check()` |
| Create or decide | Calls `create()` for missing or creating records, then loops through `decide()` and `check_change()` |
| Placeholder guard | Returns early on `Noop` or `Update` during pass one; rejects replace or recreate on pass two |
| Metadata sync | Backfills missing outputs on `Noop` and writes the record if `depends_on`, `provider`, or `group` changed |

On a `CreateFirst` replacement with generated names, `apply()` assigns fresh names and re-runs `FrontEnd.check()` before calling `replace()`. On `DriftUpdate` or `DriftReplace`, it emits `reconciler.drift.detected` with the diff before applying the repair.

When `cleanup()` runs at the end of `deploy_locked()` or `destroy_locked()`, it filters out kept unregistered orphans, logs `reconciler.orphan-deletion.skipped` with their kept dependencies, builds `delete_jobs()`, and executes them through the same `run_jobs()` scheduler.
