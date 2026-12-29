# Recovery

Stateful deployments use the records below to recover after a crash, a lost response, or an interrupted replacement or teardown.

## Stateless retries

[Stateless deployments](./durable-execution.md#stateless-deployment-execution) have no journal to replay. If Cloudflare accepts a Worker upload but the response gets lost, the running driver can still look for the unique tag it put on that upload. If the process exits, the next run no longer knows that tag. It reads the serving version and compares it with the desired configuration again.

Each driver decides what it can verify. For example, a KV namespace create with an unknown outcome looks up the title, and stops the run if no namespace has it. The next run looks up the title again and refuses to choose between duplicate matches. See [Cloudflare stateless resources](./cloudflare-internals.md#stateless-resources).

## Creating Records

Before invoking `resource.create`, `createResourceOperation` (`packages/reconciler/src/operations/operation.create.ts`) persists an intermediate `"creating"` state record. Subsequent runs use it to detect started attempts and reuse generated physical names.

### Record Persistence

`creatingRecord(params)` writes `lastOperation: "creating"` under `state:persist:<id>:creating`:

- **Recorded fields** – Stores `id`, `group`, `type`, `provider`, `lastOperationAt`, resolved `config`, `params` (with generated `physicalName` values), `dependsOn`, and `retired`. `output` stores `resource.toState(definedKey(resource, resourceParams))` for any key fields already in `params`.
- **Name preservation** – `recordedNames` reads `physicalName` fields from `"creating"` records just like completed records. Retries and subsequent deploys attempt creation and lookup under the same generated name.
- **Planner and output isolation** – `decideAction` treats `isCreatingRecord(stateNode)` as `"create"`, and the plan sets `PlanNode.mayTakeOver = true`. If the code has changed a param that forces a replace since the create, the plan shows a possible `replace` (see [Planner](./planner.md)). `loadOutput` and `readRecordedOutputs` suppress its `output` so dependents plan against unknown values.

### Deleting Unfinished Creates

When `deleteResourceOperation` (`packages/reconciler/src/operations/operation.delete.ts`) deletes a `"creating"` record (`params.creatingParams` is set), `findCreatedResource` inspects the provider before calling `resource.delete`:

| Condition | Behaviour |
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

| Capability | Behaviour |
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

Pre-create `find` covers missing records, `"creating"` records, and `drift-recreate`.

The code can change between the deploy that started a create and the deploy that recovers it. So for a `"creating"` record, the lookup first uses the params in the record, which are the ones that the create sent. A resource found there is taken over with the config and dependencies of the record, and `reconcileTakenOver` then compares it with the new code. Only if the lookup finds no resource, and the params changed, does `find` run again with the new params, under `create:desired-find`. If the resource has no lookup and its key changed in code, the deploy fails, as a second create would leave the first resource without a record.

 On `ResourceAlreadyExistsError`, `existingKey` resolves the key via `find` under `create:existing` or returns `{}` when `params` holds the entire primary key.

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

## Unknown Update Outcomes

An update can change the resource without its outcome being recorded, for example when the reply is lost or the process stops. So before each update, `applyAction` writes `pendingUpdate` to the record under `state:persist:<id>:updating`. It has the dependencies in the code of that update, and the names of the fields that the update sends. The record's `params` and `dependsOn` stay as they were. The write that records a successful update removes `pendingUpdate`.

- **Every update writes it** – This includes an update that leaves the dependencies as they are. A resource can depend on two others in both versions of the code, and an update can change which of them a field names.
- **Failed updates** – An update that fails leaves `pendingUpdate` in the record, as the provider may have applied it. If several updates fail, `pendingUpdate` collects the dependencies and fields of all of them.
- **A lost hold** – If the execution knows that it lost the deployment hold when the provider returns, it does not write the result. A create leaves the `"creating"` record if the hold was lost during the create, and the record with `needsRead` if it was lost during the read that follows. An update leaves `pendingUpdate`, a read leaves `needsRead`, and a [delete of a readable current instance](#interrupted-deletes) leaves `pendingDelete`. See [Durable Execution](./durable-execution.md#conditional-state-sessions).
- **Possible edges** – `possibleEdges(node)` returns the dependencies of the record and of `pendingUpdate` together. Deletes, cascades and placeholder checks use it, so no delete removes a resource that either version may use. `retiredInstance` also records these edges, as a replace does not show which version was live.
- **The next deploy** – `decideAction` treats each field in `pendingUpdate.fields` as changed, also when the code has gone back to the value in the record. The update also receives the values of credentials in those fields.

Possible edges can make deploy refuse a delete-first replace that would have worked with the edges that the resource really has. A deploy that updates the resource successfully removes the uncertainty.

### Promoted Instances

An entry in `retired` has no `pendingUpdate`. If an update was interrupted before its instance was retired, the entry keeps only the possible edges, and its `params` can differ from what is live. This does not matter while the instance only waits to be deleted. But when destroy [promotes a retired instance](#retired-instance-cleanup) to current, a later deploy compares the code with those `params`.

So the write that promotes an instance (`state:persist:<id>:promoted`) always adds a `pendingUpdate`:

- `dependsOn` has the possible edges of the instance.
- `fields` has every param that an update can change (`updatableParams` in `packages/reconciler/src/plan.ts`). This includes optional params that the record does not have, as the interrupted update may have added one. It leaves out params that force a replace, and `volatile` and `hidden` params, which are never compared.

If no param can be updated, for example because the class has no `update`, the write leaves `pendingUpdate` out. No update can have been interrupted then, and an uncertain param would force a replace.

**This costs one update that may not be needed.** State does not show whether an update was interrupted, so the next deploy that keeps a promoted instance updates it even if nothing was lost. That update sends every param, and it receives the value of each credential in them. So deploy can rotate a credential, or load it from its source again. If a credential cannot be issued again, deploy stops before any change with `UnobtainableCredentialError`, as for any other resource that needs the value. `plan` shows the update. The deploy after it changes nothing.

## Acknowledged Creates

When the provider answers a create, and the class has `read`, `createResourceOperation` records the result before it starts the read. This write, `state:persist:<id>:created`, has:

- the key that the provider returned
- the params, with the versions of the credentials that the create sent
- the versions of the credentials that the create returned, but not their values
- the dependencies, and the retired instances of a create-first replace
- `needsRead: true`, as the other outputs are not known yet

When the read succeeds, the next write replaces this record with the full one.

The read can take minutes for a provider that applies changes slowly. If the process stops or loses the hold in that time, the next deploy finishes the read by the recorded key, as described in [Unfinished Reads](#unfinished-reads), and `destroy` deletes the resource by that key. Without this write, only the `"creating"` record would be left. It has no key if the provider assigns the key. For a class with no `find`, such as `AccountToken`, the next deploy would then create a second resource and lose track of the first.

- **Cost** – Every create of a class with `read` makes one more write to the local state store. It makes no more calls to the provider. Classes whose key is in their params, or that have `find`, could recover without the write. They get it too, so that there is a single path for all classes, and so that the next deploy does not have to take the resource over.
- **Redelivery** – If the process stops before the write, the redelivery gets the result of the create from the journal and makes the write. If it stops after the write, the redelivery replays the write. It does not call `create` again in either case.
- **Credentials that are returned only once** – The process that received the value keeps it only in memory. If a later process needs it, it issues a new value with `rotate`. If the class has no `rotate`, the deploy fails with `UnobtainableCredentialError` before any change.
- **Limit** – If the process or the hold is lost after the provider made the resource and before the key is written, only the `"creating"` record is left. The result may be in the journal of that execution, but another deploy does not read it. If the provider assigns the key and the class has no `find`, the next deploy creates the resource again, and the first one stays in the provider without a record. Notation cannot prevent this, as such a provider gives no way to find the resource.

## Unfinished Reads

After a create or update, the operation reads the resource to get its outputs. If that read fails, the change was still made. `recordMutation` (`packages/reconciler/src/operations/deferred-checks.ts`) then records the new params, dependencies and key, with `needsRead: true`, and throws the error of the read. It does the same when the read succeeds but lacks an output that the schema requires. A class with no `read` gets no `needsRead`, as no later read could finish it. For an update, the record also keeps the outputs that only a replace can change, with the values from before the update, even if an incomplete read returned other values. The read that finishes the update is compared with them.

The next deploy finishes the read with `finishRead` (`packages/reconciler/src/durable/unfinished-read.ts`). It reads the resource by the recorded key, checks the outputs, and writes them under `state:persist:<id>:observed`. It does not repeat the create or update, and it runs with drift detection off too. In that case, deploy does not compare the params that it read with the code. After a create of a class with `readLagsCreate`, it reads again while the provider reports the resource as not found, as the read in the create does. Otherwise it could create a resource that already exists. The classes are `WorkerScript`, `WorkerSubdomain` and `ContainerApplication`. It reads up to 30 times (`maxOperationAttempts`), 2 seconds apart, so if the resource is really gone, deploy waits about a minute before it creates it again.

Until a read succeeds, no resource can use the outputs:

| Reader | Behaviour |
| :--- | :--- |
| Dependent in code | The resource itself fails in its decide node, so its dependents are blocked |
| `~state` ref | The resource with the ref fails when its params are computed |
| `plan` | The outputs are `UNKNOWN_AFTER_APPLY` |
| `destroy` | Deletes the resource by its recorded key, without the read |

**`~state` targets are read before the snapshot.** A `~state` ref is not an edge of the apply graph, so a target can depend on its reader. If the target were read only in its decide node, the target would wait for its reader, and the reader would wait for the outputs of the target, in every deploy. So `finishStateReads` reads these targets inside the deployment hold, before `notation:recorded-outputs`. If such a read fails, the deploy goes on, and `readRecordedOutputs` puts an `{ unread: reason }` entry in the snapshot, where a target that was read has `{ outputs }`. A resource with a ref to that target then fails with the error of the read. Resources that use neither are deployed.

**An unread output does not refuse a deploy early.** Before it changes anything, deploy refuses a replace that `rejectChange` rejects. A param that takes an unread output is unknown at that point, and the read can return the value that the record already has. So `validateKnownParams` does not refuse a replace that only such params force, as `plan` doesn't. It also does not report a credential as unobtainable because of such a replace. The decide node checks the resource again with the values that the read returned, before it deletes anything. If a dependency is created again, its outputs do change, and deploy refuses the replace before any change.

A read that lacks a required output does not finish the read either. This includes an immutable output that the record still has from before an update, as the record is only compared with the read. A value that fails its validator is used with a warning, as in every other read.

If the read finds no resource, the record keeps `needsRead`, `~state` refs to it resolve to `undefined`, and the decide node creates it again.

If the read finds that an update changed an output that the schema calls immutable, deploy records the new value and fails once, as it does when the read right after the update finds it.

## Takeover Guards

Two safety guards prevent a takeover from corrupting replacements or adopting the wrong remote resource.

### Replacement Key Guard

During a delete-first replacement (`params.replaces` is set), `refuseReplaced(params, key)` compares `resource.keyOf({ ...resourceParams, ...key })` against `resource.keyOf(replaces.output)` across all three takeover paths:

- **Identical key refusal** – If the keys match, lookup may have found the old instance. `refuseReplaced` restores its record and throws `ResourceAlreadyExistsError`. If the replacement may have succeeded, `pendingUpdate` keeps the changed fields and possible new dependencies. Destroy respects both sets of dependencies until reconciliation succeeds.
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
| Unknown outcome | Keeps the `"creating"` record intact for recovery |
| Failed read after the create | Writes the `"create"` record with `needsRead` (see [Unfinished Reads](#unfinished-reads)) |
| Pending after the last attempt, which carried a `callbackContext` | Unknown outcome: keeps the `"creating"` record |
| Pending after the last attempt, which carried no `callbackContext` | Restores `params.prior` or clears the `"creating"` record to `null` |
| Replacement takeover guard failure | Restores the original record. If a lost reply leaves both instances possible at that key, `pendingUpdate` keeps the changed fields and the new dependencies alongside the old ones |
| Other create failure | Restores `params.prior` or clears the `"creating"` record to `null` |

`restoreRecord` preserves `retired: record.retired ?? []` when writing a record, or writes `null` if `record` is `undefined`. Unknown outcomes match `isOutcomeUnknown(error)` (`ResourceCreationUnknownError` or `WorkflowEffectError` with `code === "EFFECT_OUTCOME_UNKNOWN"`). A provider sets `callbackContext` on a create's pending error only once its call has applied, as `R2CustomDomain` does after the attach and `WorkerScript` after the deploy, so `appliedPendingError` turns the `PendingAttemptsExhaustedError` of such a create into `ResourceCreationUnknownError`. Its message says that the create remained pending, that the resource may exist, and that the next deploy checks for it. The next deploy then reads the key (`create:creating-read`) or runs `find`, and takes the resource over.

### Deferred Validation Checks

Some provider APIs apply changes asynchronously before their read endpoint reflects them, or return incomplete metadata after succeeding. `createResourceOperation` and `updateResourceOperation` handle both via `readLagsCreate` and `recordMutation` (`packages/reconciler/src/operations/deferred-checks.ts`):

- **`readLagsCreate` 2s retry** – When `resource.readLagsCreate` is set, `createResourceOperation` passes `{ retryNotFoundMs: 2_000 }` (`READ_AFTER_CREATE_RETRY_MS`) to `readResourceOperation`. This converts `ResourceNotFoundError` into `ResourceOperationPendingError` while preserving `callbackContext`.
- **Deferred error persistence** – `recordMutation` checks credential validity/presence and `assertComputedFields`, makes the write of an [acknowledged create](#acknowledged-creates), and then runs `readResourceOperation`, and `assertRequiredOutputs` in order, and stops at the first error. It persists the `"create"` or `"update"` record before it throws, so state tracks the live resource. If the outputs were not read in full, the record has `needsRead` (see [Unfinished Reads](#unfinished-reads)). Errors that stop the workflow, such as `InfrastructureError`, are thrown without a write, and the redelivery continues from the journal.

## Replacement Strategies

`packages/reconciler/src/durable/reconcile.ts` executes either `replaceCreateFirst` or a delete-first replacement based on `replaceOrder(resource, requestedOnly)`.

### Create-First Replacement

`replaceCreateFirst` runs under scope `replace:create`:

1. **Generate new names** – Calls `generateNamesStep` (`replace:create:physical-names`).
2. **Retire prior instance** – Captures `retiredAt` in `replace:create:retired-at` and appends `retiredInstance(session.node, shared.dependsOn, retiredAt)` to `session.node.retired ?? []`.
3. **Create beside old resource** – Calls `createResourceOperation` with `retired` so `"creating"` and `"create"` writes carry the retired list atomically. In `dryRun`, emits a `delete` `dry-run` event with `reason: "retired"`.
4. **Post-takeover handling** – Calls `reconcileTakenOver` if `tookOver` is true, leaving retired instances for the cleanup graph at the end of `deploy`.

**Code can take back the key of a retired instance.** This needs a type with `replaceCreatesFirst`, whose key comes from code. For example, the key changes from `old` to `new`, the delete of `old` fails, and code goes back to `old`. `otherInstances` (`packages/reconciler/src/operations/operation.create.ts`) leaves out the retired instance with the key of the record in each write of a create, as the cleanup would otherwise delete the resource that the record describes. A create that fails writes back the record with the whole list. Plan leaves out the same instance. A KV value's create refuses a key that exists, so that deploy fails and changes nothing. Deploying the version with `new` again deletes `old`, and then the version with `old` deploys.

### Retired Instance Cleanup

`deleteRetiredInstances` (`packages/reconciler/src/durable/reconcile.ts`) iterates `node.retired ?? []` oldest first (`index = 0, 1, ...`) under `step.scope("retired:<index>")`:

- **Per-instance slicing** – After `deleteResourceOperation` deletes instance `index` (passing `readRetiredDeletion` if `deleteTakesDependents` is set), its `remove` callback calls `session.persist({ ...toPersistedState(node, node.dependsOn!), retired: [...kept, ...instances.slice(index + 1)] }, "retired:<index>")`, where `kept` holds the earlier instances that the provider refused to delete.
- **Past a refusal** – A refused instance stays retired, and the later instances are still deleted. State cannot tell which instance of a record a dependent uses, so the refused instance can be one that a later instance of another record uses, while this record's later instances are free.
- **Error attribution** – State-write errors (`writing === true`, such as `VersionConflict`), `InfrastructureError`, and `WorkflowCancelledError` rethrow as-is. After the last instance, the provider refusals are thrown as one `retiredDeleteError`, which names each refusal, has the first as its cause, and names the dependent resources declared in code during `"deploy"`. During `"destroy"`, `deleteResource` deletes the current instance anyway and promotes the oldest retired instance that is left (see [Promoted Instances](#promoted-instances)). It then throws the refusal, with a sentence that says whether the current instance was deleted, or with the current instance's error as well when that delete also failed. In that case the record stays with the instances that are left, as the later retired instances may have been deleted.

### Delete-First Replacement

A delete-first replacement runs across three nodes of the [apply graph](./durable-execution.md#apply-graph):

1. **Blocking records** – Before the replace, a `del-for:D:Y` node deletes each record D that blocks the delete of Y, under `notation:deploy:<Y>:replace:dependents:<D>` with `stateKey` `replace:<encodedResourceId>`, `reason: "dependency-replaced"` and `replacedDependency: Y`. `decide:Y` has already checked `assertOrphanDeleteAllowed` and `rejectChange(..., { replace: true })` for each (respecting `findReplaceOverride`), under `replace:dependents`. A record that is applied before Y decides loses only its retired instances, and so does a record in code that no longer depends on Y and is applied, or for a placeholder updated by its `full` node, before `replace-delete:Y` (see [Apply Graph](./durable-execution.md#apply-graph)).
2. **Retired and active deletion** – `replace-delete:Y` (`deleteForReplace`), under `replace:delete`, calls `deleteRetiredInstances`, reads `readDeletion` (`dependents` step) if `deleteTakesDependents` is set, and runs `deleteResourceOperation` removing the store entry.
3. **Fresh session create** – `apply:Y` opens a new `openStateSession` under `replace:create` because the prior store instance was deleted. It calls `createResourceOperation` with `prior: undefined` and `replaces: { ...session.node, retired: [] }`. A placeholder of a cycle is created without the contributions of the other members, and its `full` node adds them.

A delete-first replace that a takeover decides inside `apply:Y`, or that a `refresh` or `repair` node of Y decides because an output that Y reads in a param that forces a replace changed in an earlier refresh, runs steps 2 and 3 inline. It cannot delete blocking records first, so `assertNoBlockingDependents` (`blocking:list` step) fails with a message to deploy again if one exists.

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

`destroy` constructs a base order from registered orphans in `sweepSteps` order followed by `orderDestroyUnits(opts.resources)` with each unit's `members` reversed. This is the reverse of the deploy order. The code can declare a cycle that deploy refuses, as no member can be created first. Deploy then made no change, so the cloud has what an earlier deploy created. `orderDestroyUnits` does not throw for such a cycle. It keeps the members in their input order, and `orderDeletes` orders the deletes that block each other by the edges in state.

`orderDeletes` (`packages/reconciler/src/orphan-sweep.ts`), the sweep's function, orders the deletes by `edgesById`, each record before the records it depends on, with the base order to break ties. Where the edges form a loop, as they do for every cycle, the record taken next is one that no remaining record blocks the delete of by `blocksDeleteOf`, and an edge that state records counts for more than an edge in code.

- **Declared resources** – Deleted under `notation:destroy:<encodedId>`.
- **Orphans** – Instantiated from state via `instantiateRecord` and deleted under `notation:orphans:<encodedId>`.

`destroy` then runs the deletes as the [cleanup graph](./durable-execution.md#cleanup-graph), with the members of each deploy unit chained. A delete that fails blocks only the deletes of the records it depends on. Every other delete runs, and `destroy` then reports every failure and every blocked record together.

State cannot tell which instance of a record a dependent uses, so a loop of records can hide an order of instances. So the waits between records in the same loop are ordering-only: a refused delete in the loop does not stop the others, and each destroy deletes what no other resource uses. A later destroy finishes. `unblockLoops` finds the loops among the edges that state records, the records' `dependsOn` and the edges of their retired instances, and not among the edges in code. An edge in code that no update reached the cloud with, after a failed deploy, would otherwise join two records in a loop and make a wait for a real dependency ordering-only. A record written before edges were recorded has no `dependsOn`, and takes the edges in code instead, through `recordedEdges` (`packages/reconciler/src/plan.ts`), as deploy and plan do.
