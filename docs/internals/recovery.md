# Recovery

The reconciler prevents orphaned cloud resources, duplicated creates, and broken dependency chains across process crashes, ambiguous responses, interrupted replacements, and teardowns.

## Creating Records

Before invoking `resource.create`, `createResourceOperation` (`packages/reconciler/src/operations/operation.create.ts`) persists an intermediate `"creating"` state record. Subsequent runs use it to detect started attempts and reuse generated physical names.

### Record Persistence

`creatingRecord(params)` writes `lastOperation: "creating"` under `state:persist:<id>:creating`:

- **Recorded fields** – Stores `id`, `group`, `type`, `provider`, `lastOperationAt`, resolved `config`, `params` (with generated `physicalName` values), `dependsOn`, and `retired`. `output` stores `resource.toState(definedKey(resource, resourceParams))` for any key fields already in `params`.
- **Name preservation** – `recordedNames` reads `physicalName` fields from `"creating"` records just like completed records. Retries and subsequent deploys attempt creation and lookup under the same generated name.
- **Planner and output isolation** – `decideAction` treats `isCreatingRecord(stateNode)` as `"create"` and sets `PlanNode.mayTakeOver = true`. `loadOutput` and `readRecordedOutputs` suppress its `output` so dependents plan against unknown values.

### Deleting Unfinished Creates

When `deleteResourceOperation` (`packages/reconciler/src/operations/operation.delete.ts`) deletes a `"creating"` record (`params.creatingParams` is set), `findCreatedResource` inspects the provider before calling `resource.delete`:

| Condition | Behavior |
| :--- | :--- |
| Missing find match | Skips remote delete with `reason: "not-created"` and removes record |
| Undefined key field | Skips remote delete with `reason: "key-unknown"` and removes record |
| Defined key fields | Runs `delete` with `resource.key`, treating `ResourceNotFoundError` as deleted |

When `resource.find` exists, it runs under `delete:find` with `creatingParams` and skips on a `null` match; otherwise `findCreatedResource` checks whether any `resource.key` field is `undefined`. Skipped remote deletes emit `status: "skip"`.

## Unknown Create Outcomes

Each create attempt inside `retryPending` runs through `@notation/durable`'s `step.effect` so a crash or indeterminate failure never blindly invokes `create` a second time.

### Durable Effect Execution

`createAttempt` executes `step.effect("create:remote:effect:<attempt>", ...)` with these constants from `packages/reconciler/src/operations/operation.create.ts`:

- **`CREATE_LOOKUP_RETRY_MS = 1_000`** – Durable delay (`retryIn`) between unknown-outcome lookups.
- **`MAX_CREATE_LOOKUP_ATTEMPTS = 10`** – Upper cap on lookup retries (`Math.min(params.maxOperationAttempts ?? DEFAULT_MAX_OPERATION_ATTEMPTS, MAX_CREATE_LOOKUP_ATTEMPTS)`).
- **`failsOn` predicate** – Treats errors as terminal for the effect when `lookup === undefined || !ResourceCreationUnknownError.is(error)`. `ResourceAlreadyExistsError` routes to takeover, while `ResourceOperationPendingError` advances `retryPending` with a new `effectId` and `callbackContext`. A pending error with no `callbackContext` means the attempt made nothing; one with a context means the provider's call applied and the next attempt only waits or checks.
- **Credential stripping** – `perform` calls `holdCreated(resource, ...)` to extract and hold credentials in memory. Only `key`, credential versions, and `invalid` names are journaled in the effect result.
- **Credential versions in the input** – Before the effect, the step `create:remote:sent:<attempt>` records the credential versions in the params. The effect's input names those versions, not the current ones. A redelivery holds no credential values, so it can rotate a credential again, and its params then name a newer version. If the input named the newer version, durable would refuse to continue the effect that the first delivery began, with `EFFECT_REQUEST_MISMATCH`. With the recorded versions, the redelivery continues that effect. `perform` always sends the values that the delivery holds, and reports their versions.

### Effect Lookup Functions

`getLookupFunction(resource, resourceParams, sent)` selects how `step.effect` probes the provider after an indeterminate attempt:

| Capability | Behavior |
| :--- | :--- |
| Find operation | Calls `findResourceKey` and settles or returns `not-found` |
| Read without computed key | Calls `read` and treats `ResourceNotFoundError` as `not-found` |
| No lookup operation | Returns `undefined` and keeps the `"creating"` record |

For `resource.find`, a match returns `{ status: "settled", result: { key, lookedUp: true, sent } }` and `null` returns `{ status: "not-found" }`. For `resource.read`, success or a non-throttled `ResourceOperationPendingError` returns `settled()`, while other errors – including `error.throttled` – rethrow so the effect retries later. When no lookup is available, the `"creating"` record stays in state on `ResourceCreationUnknownError` or `EFFECT_OUTCOME_UNKNOWN`.

A lookup cannot tell which delivery's create made the resource. So `sent` is the set of versions that the first delivery recorded, which is the oldest that the resource can have. The takeover records those versions, and the consumer's `refresh` node then sends the current value. If the lookup reported the newer versions, a resource that still has a revoked value would look up to date. This is safe only because the lookup's answer does not depend on credential values. `find` and `read` receive params with credential markers, not values. Only `create` and `update` receive values, through `revealCredentials`. A credential cannot be in a key field, because `assertNoReplaceOnlyCredential` refuses a credential in a param that forces a replace.

## Resource Takeovers

When an existing resource matches the target identity, `takeOver` adopts it into state and delegates to `reconcileTakenOver` (`packages/reconciler/src/durable/reconcile.ts`).

### Takeover Paths

`createResourceOperation` enters `takeOver(step, params, key)` through three paths:

| Path | Trigger |
| :--- | :--- |
| Pre-create find | `create:find` locates an existing match before writing `"creating"` |
| Effect lookup settlement | `getLookupFunction` settles an indeterminate create with `created.lookedUp === true` |
| Already-exists error | `createAttempt` throws `ResourceAlreadyExistsError` and `existingKey` resolves the key |

Pre-create `find` covers missing records, `"creating"` records, and `drift-recreate`. On `ResourceAlreadyExistsError`, `existingKey` resolves the key via `find` under `create:existing` or returns `{}` when `params` holds the entire primary key.

### Observed Parameter Mapping

`takeOver` reads the remote resource under `create:takeover` (`readRemoteOperation`) and calls `setRecordedOutput(resource, { ...key, ...output })`. Credentials receive `null`-version markers because existing secrets cannot be read. It then persists a `"create"` record under `state:persist:<id>:taken-over` using `observedParams(resource, remote ?? {}, resourceParams)`:

```ts [packages/reconciler/src/operations/operation.create.ts]
const unread = Object.fromEntries(
  set.filter(([name]) => remote[name] === undefined),
);
const { changed, replaceFields } = diffParams(resource.schema, {}, unread, {
  canUpdate: Boolean(resource.update),
});
const kept = new Set(replaceFields.map((field) => field.name));
const leftOut = new Set(changed.filter((name) => !kept.has(name)));
```

Mutable params omitted by `remote` are left out of the persisted record so the next comparison updates them. Unread `immutable`, key, or non-updatable params keep their desired values so missing read fields never trigger a spurious replacement.

### Post-Takeover Reconciliation

When `createResourceOperation` returns `{ tookOver: true }`, `applyAction` calls `reconcileTakenOver(step, opts, shared)`:

- **Fresh state session** – Opens a new `openStateSession` under scope `taken-over` with `stateKey` `:after-takeover`. This prevents collisions with `state:persist:<id>:taken-over`.
- **No repeat drift read** – Runs `decideAction` directly against the newly read record and emits `reconciler.deploy.decision`. It then invokes `applyAction` inline with `executionId: "${shared.executionId}/taken-over"`, so a delete-first replace that it decides fails if a record blocks the delete (see [Delete-First Replacement](#delete-first-replacement)).

## Takeover Guards

Two safety guards prevent a takeover from corrupting replacements or adopting the wrong remote resource.

### Replacement Key Guard

During a delete-first replacement (`params.replaces` is set), `refuseReplaced(params, key)` compares `resource.keyOf({ ...resourceParams, ...key })` against `resource.keyOf(replaces.output)` across all three takeover paths:

- **Identical key refusal** – If `changedKeys` is empty, the existing resource may be the replaced instance still lingering in provider listings. `refuseReplaced` restores `params.replaces` via `restoreRecord` and throws `ResourceAlreadyExistsError` so the next deploy deletes and recreates cleanly.
- **Scope limit** – `refuseReplaced` runs only inside the immediate delete-first replacement. Later deploys that recover `"creating"` records, or `blocksDeleteOf` dependents recreated later in the same run, have `params.replaces === undefined`.

### Uniqueness Guard

When `create` throws `ResourceAlreadyExistsError`, `existingKey(step, params, error)` prevents ambiguous adoption:

- **Computed primary keys** – If `hasComputedPrimaryKey(resource)` is true and `resource.find` is absent, `existingKey` throws `ResourceAlreadyExistsError` noting the provider-assigned key.
- **Empty or multi-match `find`** – If `find` returns `null`, `existingKey` throws `ResourceAlreadyExistsError`. Provider `find` helpers (such as `findOnlyInPages`) must fail whenever multiple remote resources match.

### Readability Requirement

`refuseUnreadable` and `takeOver` enforce that `resource.read` is implemented before adopting an existing resource. Without `read`, `noReadError` throws and instructs the operator to delete the remote resource manually.

## Failed Create Recovery

After a create error, `createResourceOperation` either leaves the `"creating"` record intact for recovery or rolls state back to its starting snapshot.

### Record Restoration

`restoreRecord(params, record = params.prior)` writes under `state:persist:<id>:restored`:

| Outcome | State |
| :--- | :--- |
| Unknown outcome or failed read | Keeps the `"creating"` record intact for recovery |
| Pending after the last attempt, which carried a `callbackContext` | Unknown outcome: keeps the `"creating"` record |
| Pending after the last attempt, which carried no `callbackContext` | Restores `params.prior` or clears the `"creating"` record to `null` |
| Replacement takeover guard failure | Restores `params.replaces ?? params.prior` so the next deploy replaces |
| Other create failure | Restores `params.prior` or clears the `"creating"` record to `null` |

`restoreRecord` preserves `retired: record.retired ?? []` when writing a record, or writes `null` if `record` is `undefined`. Unknown outcomes match `isOutcomeUnknown(error)` (`ResourceCreationUnknownError` or `WorkflowEffectError` with `code === "EFFECT_OUTCOME_UNKNOWN"`). A provider sets `callbackContext` on a create's pending error only once its call has applied, as `R2CustomDomain` does after the attach and `WorkerScript` after the deploy, so `appliedPendingError` turns the `PendingAttemptsExhaustedError` of such a create into `ResourceCreationUnknownError`. Its message says that the create remained pending, that the resource may exist, and that the next deploy checks for it. The next deploy then reads the key (`create:creating-read`) or runs `find`, and takes the resource over. Replacement takeover guard failures occur in `existingKey`, `refuseReplaced`, or `refuseUnreadable`.

### Deferred Validation Checks

Some provider APIs apply changes asynchronously before their read endpoint reflects them, or return incomplete metadata after succeeding. `createResourceOperation` and `updateResourceOperation` handle both via `readLagsCreate` and `firstDeferredError` (`packages/reconciler/src/operations/deferred-checks.ts`):

- **`readLagsCreate` 2s retry** – When `resource.readLagsCreate` is set, `createResourceOperation` passes `{ retryNotFoundMs: 2_000 }` (`READ_AFTER_CREATE_RETRY_MS`) to `readResourceOperation`. This converts `ResourceNotFoundError` into `ResourceOperationPendingError` while preserving `callbackContext`.
- **Deferred error persistence** – `firstDeferredError` checks credential validity/presence, `assertComputedFields`, `readResourceOperation`, and `assertRequiredOutputs` in order, capturing the first `ValueValidationError` or `SchemaStructureError`. The caller persists `"create"` or `"update"` before throwing so state tracks the live resource; any other error throws immediately (`updateResourceOperation` restores `{ ...params.persistedOutput, ...params.resource.output }` if the read fails).

## Replacement Strategies

`packages/reconciler/src/durable/reconcile.ts` executes either `replaceCreateFirst` or a delete-first replacement based on `replaceOrder(resource)`.

### Create-First Replacement

`replaceCreateFirst` runs under scope `replace:create`:

1. **Generate new names** – Calls `generateNamesStep` (`replace:create:physical-names`).
2. **Retire prior instance** – Captures `retiredAt` in `replace:create:retired-at` and appends `retiredInstance(session.node, shared.dependsOn, retiredAt)` to `session.node.retired ?? []`.
3. **Create beside old resource** – Calls `createResourceOperation` with `retired` so `"creating"` and `"create"` writes carry the retired list atomically. In `dryRun`, emits a `delete` `dry-run` event with `reason: "retired"`.
4. **Post-takeover handling** – Calls `reconcileTakenOver` if `tookOver` is true, leaving retired instances for the cleanup graph at the end of `deploy`.

### Retired Instance Cleanup

`deleteRetiredInstances` (`packages/reconciler/src/durable/reconcile.ts`) iterates `node.retired ?? []` oldest first (`index = 0, 1, ...`) under `step.scope("retired:<index>")`:

- **Per-instance slicing** – After `deleteResourceOperation` deletes instance `index` (passing `readRetiredDeletion` if `deleteTakesDependents` is set), its `remove` callback calls `session.persist({ ...toPersistedState(node, node.dependsOn!), retired: [...kept, ...instances.slice(index + 1)] }, "retired:<index>")`, where `kept` holds the earlier instances that the provider refused to delete.
- **Past a refusal** – A refused instance stays retired, and the later instances are still deleted. State cannot tell which instance of a record a dependent uses, so the refused instance can be one that a later instance of another record uses, while this record's later instances are free.
- **Error attribution** – State-write errors (`writing === true`, such as `VersionConflict`), `InfrastructureError`, and `WorkflowCancelledError` rethrow as-is. After the last instance, the provider refusals are thrown as one `retiredDeleteError`, which names each refusal, has the first as its cause, and names the dependent resources declared in code during `"deploy"`. During `"destroy"`, `deleteResource` deletes the current instance anyway and promotes the oldest retired instance that is left. It then throws the refusal, with a sentence that says whether the current instance was deleted, or with the current instance's error as well when that delete also failed. In that case the record stays with the instances that are left, as the later retired instances may have been deleted.

### Delete-First Replacement

A delete-first replacement runs across three nodes of the [apply graph](./durable-execution.md#apply-graph):

1. **Blocking records** – Before the replace, a `del-for:D:Y` node deletes each record D that blocks the delete of Y, under `notation:deploy:<Y>:replace:dependents:<D>` with `stateKey` `replace:<encodedResourceId>`, `reason: "dependency-replaced"` and `replacedDependency: Y`. `decide:Y` has already checked `assertOrphanDeleteAllowed` and `rejectChange(..., { replace: true })` for each (respecting `findReplaceOverride`), under `replace:dependents`. A record that is applied before Y decides loses only its retired instances, and so does a record in code that no longer depends on Y and is applied, or for a placeholder updated by its `full` node, before `replace-delete:Y` (see [Apply Graph](./durable-execution.md#apply-graph)).
2. **Retired and active deletion** – `replace-delete:Y` (`deleteForReplace`), under `replace:delete`, calls `deleteRetiredInstances`, reads `readDeletion` (`dependents` step) if `deleteTakesDependents` is set, and runs `deleteResourceOperation` removing the store entry.
3. **Fresh session create** – `apply:Y` opens a new `openStateSession` under `replace:create` because the prior store instance was deleted. It calls `createResourceOperation` with `prior: undefined` and `replaces: { ...session.node, retired: [] }`. A placeholder of a cycle is created without the contributions of the other members, and its `full` node adds them.

A delete-first replace that a takeover decides inside `apply:Y`, or that a `refresh` node of Y decides because an output that Y reads in a param that forces a replace changed in an earlier refresh, runs steps 2 and 3 inline. It cannot delete blocking records first, so `assertNoBlockingDependents` (`blocking:list` step) fails with a message to deploy again if one exists.

## Output Backfill

When a resource decides `noop` despite an incomplete or stale state record, `applyAction` repairs state without calling `update` at the provider.

### Missing Required Outputs

`applyAction` checks `findMissingOutputs(resource, session.node.output)` on `noop` resources. If it catches `SchemaStructureError` (for instance after a post-operation validation failure), `recoverOutputs` (`packages/reconciler/src/durable/reconcile.ts`) runs `readResourceOperation` under `output-read`.

`recoverOutputs` merges `{ ...session.node.output, ...readResult }`, persists the record when `!opts.dryRun`, and rethrows if any required output remains absent. Resources without `read` fail earlier in `assertOutputsRecoverable`.

### Metadata Rewrites

When a `noop` resource has all required outputs and `!opts.dryRun`, `applyAction` checks `!hasSameEdges(session.node, dependsOn)`, `recorded.provider !== resource.provider`, and `!sameGroup(recorded.group, resource.group)`. If any differ, `rewriteRecord` (`packages/reconciler/src/durable/reconcile.ts`) updates state metadata without invoking provider operations.

## Destroy Traversal

`destroy` (`packages/reconciler/src/durable/destroy.ts`) acquires the deployment hold, lists state once under `notation:orphans:list`, and deletes every registered record, each after the records that depend on it.

### Edge Merging

For every declared resource in `opts.resources`, `destroy` merges three edge sets into `edgesById`:

| Source | Edges |
| :--- | :--- |
| Code graph | `getDependencyIds(resource)` |
| State record | `recordById.get(resource.id)?.dependsOn ?? []` |
| Retired instances | `retired[].dependsOn` from `sweptRecords` |

Merging retired edges ensures dependents left behind by an interrupted deploy are deleted before the retired instances they still reference.

### Unregistered Record Retention

Before deleting anything, `destroy` identifies records whose type has no class in `workflowRegistry(opts)`:

- **Type-mismatched declared records** – If `resource.type !== node.type` and `resolveRecordClass(registry, node)` is `undefined`, `keep(node, edgesById, kept)` marks the record and all transitive dependencies (including desired resources) in `kept`. It also emits `reconciler.orphan-deletion.skipped` with `workflow: "destroy"`.
- **Unregistered orphans** – `sweepSteps` runs `keep` on unregistered orphans and emits `reconciler.orphan-deletion.skipped` for each. Records whose `node.type` has a registered class still delete via `instantiateRecord`, even when `node.type !== declared.type`.

### Delete Order

`destroy` constructs a base order from registered orphans in `sweepSteps` order followed by `orderDeployUnits(opts.resources).reverse()` with each unit's `members` reversed.

`orderDeletes` (`packages/reconciler/src/orphan-sweep.ts`), the sweep's function, orders the deletes by `edgesById`, each record before the records it depends on, with the base order to break ties. Where the edges form a loop, as they do for every cycle, the record taken next is one that no remaining record blocks the delete of by `blocksDeleteOf`, and an edge that state records counts for more than an edge in code.

- **Declared resources** – Deleted under `notation:destroy:<encodedId>`.
- **Orphans** – Instantiated from state via `instantiateRecord` and deleted under `notation:orphans:<encodedId>`.

`destroy` then runs the deletes as the [cleanup graph](./durable-execution.md#cleanup-graph), with the members of each deploy unit chained. A delete that fails blocks only the deletes of the records it depends on. Every other delete runs, and `destroy` then reports every failure and every blocked record together.

State cannot tell which instance of a record a dependent uses, so a loop of records can hide an order of instances. So the waits between records in the same loop are ordering-only: a refused delete in the loop does not stop the others, and each destroy deletes what no other resource uses. A later destroy finishes. `unblockLoops` finds the loops among the edges that state records, the records' `dependsOn` and the edges of their retired instances, and not among the edges in code. An edge in code that no update reached the cloud with, after a failed deploy, would otherwise join two records in a loop and make a wait for a real dependency ordering-only. A record written before edges were recorded has no `dependsOn`, and takes the edges in code instead, through `recordedEdges` (`packages/reconciler/src/plan.ts`), as deploy and plan do.
