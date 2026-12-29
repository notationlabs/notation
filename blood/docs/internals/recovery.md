# Recovery

Notation Deploy recovers interrupted deployments from persisted `Record` fields rather than a separate workflow journal. Before repeating any mutation, the engine inspects `lastOperation`, recorded keys, `params`, `pendingUpdate`, `pendingDelete`, `needsRead`, and `retired` across `blood/packages/cli/create.blood`, `delete.blood`, `engine.blood`, and `sweep.blood`.

```mermaid [create recovery flow]
sequenceDiagram
  participant Engine as create()
  participant State as State store
  participant Cloud as Cloud provider
  Engine->>State: write(lastOperation: creating, recorded key)
  Engine->>Cloud: Cloud.create(sent)
  Cloud-->>Engine: Fault.Unknown
  loop up to CREATE_ATTEMPTS (10)
    Engine->>Engine: sleep 1s
    Engine->>Cloud: lookup() (find + read)
    alt resource found
      Cloud-->>Engine: observed record
      Engine->>State: write(lastOperation: create)
    else confirmed NotFound
      Engine->>State: State.renew()
      Engine->>Cloud: retry Cloud.create(sent)
    else lookup failed
      Cloud-->>Engine: non-NotFound fault
      Engine-->>Engine: stop without retrying
    end
  end
```

## Creating records and takeover

Before invoking `Cloud.create()`, `create()` writes a `Creating` record containing `recorded_key(kind, params)`, which collects primary keys and `secondary` fields. If a prior `Creating` record already exists, `can_recover()` checks whether `kind.reads` is true and either `kind.finds` is true or the record already has all primary keys via `known_key()`.

When recovery is possible, `create()` calls `lookup()` before retrying. If `lookup()` confirms absence and `record.params` equals the previous params, `search` is turned off so the engine does not query the provider a second time. When recovery is impossible, `create()` refuses key changes and emits `reconciler.create.repeated`. For types with `kind.finds`, `create()` also searches before the first write to catch pre-existing resources.

| Evidence | Next action |
| :--- | :--- |
| Confirmed absence | Proceed with create within the retry cap |
| Matching instance found | Take over the instance and compare observed params against desired params |
| Lookup error | Stop immediately because a failed lookup does not prove absence |
| Create reports exists | Attempt lookup and takeover when recoverable, otherwise restore the prior record and fail |
| Create outcome unknown | Sleep 1 second, look up, check the lock, and retry up to 10 attempts if recoverable |
| Post-create validation error | Persist the create record with returned keys and fail so the next run inspects it |

`cloudflare/tokens/AccountToken` never retries automatically on `Fault.Unknown` because Cloudflare allows duplicate token names. `unknown_create()` returns a message asking the operator to check for an untracked token before redeploying.

On takeover, `observed_params()` builds the observed parameter map while preventing spurious replacements when a read omits write-only or default fields:

```blood [blood/packages/cli/create.blood]
for (name, value) in entries(fields) {
    if kind.hidden.contains(name) {
        continue
    }
    if remote.get_view(name) is .Some(found) && (sent || !contains_credential(found)) {
        observed.insert(name.clone(), found.to_owned())
    } else if kind.is_stable(name) || kind.updatable.is_empty() ||
        (kind.defaults.get_view(name) is .Some(default) && notation.same(value, default)) {
        observed.insert(name.clone(), value.clone())
    }
}
```

Graph providers delegate observation to `op: "observe"`, returning observed `params` and `output` maps directly.

`take_over()` enforces two safety guards:

- **Replacement key guard** – If `same_key()` finds the old key, `take_over()` restores the old record and fails with `Fault.Exists`. After a lost reply, `pending_update` also keeps the changed fields and possible new dependencies until deploy can tell which instance survived.
- **Retired deduplication** – Drops any `retired` entry whose key matches the recovered output via `Retired.has_key()`.

On a hard refusal (`Fault.Refused` or a failed `FrontEnd.write_file()`), `restore()` writes back `prior` or removes the record when none existed. On `Fault.Unknown` or post-create validation failures, the record stays in state with its key intact.

## Interrupted deletes

An error from a delete doesn't show whether the instance is gone, because the provider can delete it before the reply is lost. So the engine reads the instance after every failed delete, if its type has a read:

| The read | Result |
| :--- | :--- |
| Finds no instance | The delete succeeded, and the deploy or destroy continues |
| Finds the instance | The delete failed, and its error is reported. The record stays as it was |
| Finds the instance, but the provider may still be deleting it | The error is reported, and the record keeps `pendingDelete` |
| Fails | The error of the delete is reported, and the record keeps `pendingDelete` |

This applies to current instances, retired instances, and instances whose create did not finish. Only the record of a current instance has `pendingDelete`.

Before deleting a current instance that the provider can read, the engine saves `pendingDelete: true`. The process can stop after the provider deletes the instance and before the engine removes the record.

If the next deploy still declares the resource, it checks whether the instance exists, even with drift detection off. A successful read clears the mark. If the instance is gone, deploy creates it again. A `~state` reference sees an unknown value during planning and no value for the missing instance during that deploy. A failed read blocks those readers.

Direct references use the current instance. When `pendingDelete` is set, plan treats the outputs as if deploy might recreate the resource. A saved provider ID or computed output can change even when the resource's own parameters are unchanged.

## Pending updates and unfinished reads

Before calling `Cloud.update()`, `update()` persists `pending_update` containing both the new `depends_on` list and the changed `fields`. Because the cloud may still be running either the old or new configuration after an interrupted update, `Record.current_edges()` returns the union of `depends_on` and `pending_update.depends_on`.

On the next run, `compare()` treats every field in `pending_update.fields` as unknown, forcing reconciliation. `before_write()` drops `pending_update.fields` from the previous params and overlays any `change.observed` values so credential checks reconsider every modified path.

After either `Cloud.create()` or `Cloud.update()` succeeds, `needs_read` stays true for readable types until `finish_read()` completes:

| Condition | Recovery behavior |
| :--- | :--- |
| Create lags propagation | Retries `NotFound` up to 30 times with 2-second sleeps when `read_lags_create` is true |
| Absent read on resume | Keeps `needs_read` set and converts the subsequent decision to `DriftRecreate` |
| Immutable output changed | Fails after an update read while keeping the newly read value in state |
| Non-readable type | Copies params into output, validates required outputs, and clears pending flags |

## Replacements, retired instances, and destroy

Create-first replacement appends the previous instance to `retired` with `retired_at` and `current_edges()` before creating the replacement. During cleanup, `delete_retired()` in `blood/packages/cli/delete.blood` skips any retired entry whose key matches the live `output` or `params` via `Retired.has_key()`. After each successful delete or skip, `delete_retired()` writes the remaining `retired` slice back to state so partial progress survives interruptions.

Delete-first replacement calls `delete_blockers()` before deleting the old instance. It reads fresh state, collects all blocking dependents via `blockers()`, checks the guards and available credential values of the dependents it must recreate, then deletes blockers in order. Delete-first replacement after a takeover passes `late: true` and fails instead of cascading deletes against unexpected dependents.

When deleting an unfinished `Creating` record, `delete_instance()` uses `Cloud.find()` if available and returns `Skipped("not-created")` or `Skipped("key-unknown")` when the resource cannot be identified. Provider refusals stay isolated as `Deletion.Refused` so sweeps continue to unrelated instances, while state-store failures raise `EngineError` and stop the run.

During `destroy`, if retired instances are refused deletion, `delete_record()` still attempts to delete the current instance. If the current instance deletes cleanly, `promote()` moves the oldest surviving retired entry into the live slot so either engine can retry cleanup later:

```blood [blood/packages/cli/delete.blood]
next.last_operation = .Create
next.retired = remaining.slice(1, remaining.len())
next.pending_update = if kind.updatable.is_empty() { .None } else {
    .Some(PendingUpdate { depends_on: oldest.depends_on.clone(), fields: kind.updatable.clone() })
}
```

In `blood/packages/cli/sweep.blood`, `sweep()` identifies any orphan record whose type is unregistered (non-source with `Cloud.kind()` returning `.None`), marks it and its entire transitive dependency chain via `keep_dependencies()` as kept, and logs `reconciler.orphan-deletion.skipped` until the missing provider is reinstalled.
