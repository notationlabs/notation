# Durable Execution

The `@notation/reconciler/durable` driver expresses `deploy` and `destroy` as `@notation/durable` async-generator workflows. Notation owns desired-state decisions, cycle convergence, and provider lifecycles, while the durable runtime owns step journaling, non-blocking delays, and atomic store state.

## Workflow Architecture

Both `deploy` (`packages/reconciler/src/durable/deploy.ts`) and `destroy` (`packages/reconciler/src/durable/destroy.ts`) accept a `DurableStep` primitive and a `DurableStateBackend` (`packages/reconciler/src/durable/state-backend.ts`) tied to a `deploymentId` (`<app>:<stage>`).

### Pre-flight Steps

Before acquiring the deployment hold, `deploy` runs two checks:

- **Dependency presence** – `assertDependenciesPresent(opts.resources)` verifies that every dependency is in the deployment or already has an output.
- **Cached validation** – `step.run("notation:validate", ...)` runs `checkOverrides` and `validateKnownParams` once. Later deliveries of the execution replay the step, so they skip re-running `deriveParams`, re-checking `rejectChange` or `assertOrphanDeleteAllowed`, and re-collecting `UnobtainableCredentialError`.

Inside `withDeploymentHold`, `deploy` re-checks `opts.overrides` under `notation:overrides` against any prior holder's state. It snapshots `~state` targets once under `notation:recorded-outputs` via `readRecordedOutputs`, calls `prefetchSources` with those outputs in the `notation:prefetch` step until that step has once succeeded, or at the first source `read` or `loadCredential` that runs in a delivery that replays the step (see [Secrets Engine](./secrets-engine.md#source-prefetching)), walks `orderDeployUnits(opts.resources)` (`reconcileCycle` or `reconcileResource`), and finishes with the [cleanup graph](#cleanup-graph). A failure in the walk throws before the cleanup graph, so orphans and retired instances stay until a deploy succeeds. A dependent that the failed deploy did not move then keeps working against the retired instance that it still uses.

### Cleanup Graph

Deploy's cleanup and `destroy` delete records through the same code. Each caller makes a delete order, and `buildDeleteGraph` (`packages/reconciler/src/delete-graph.ts`) turns that order into a graph. `runDeleteGraph` (`packages/reconciler/src/durable/cleanup.ts`) runs the graph as a `step.dag` under the key `notation:cleanup`.

The callers make their delete orders as they did when they deleted one record at a time:

| Caller | Records and edges | Order |
| :--- | :--- | :--- |
| `cleanup` (deploy) | Orphans with their own edges and the edges of their retired instances. Records in code that list retired instances, with only the edges of those instances | `sweepSteps`. Records in a loop of edges, and the records that depend on them, come first in storage order |
| `destroy` | Every record, with the edges in code, the edges in the record and the edges of retired instances | The walk described in [Recovery](./recovery.md#destroy-traversal) |

In the graph, each delete waits for these deletes:

- **The deletes of its dependents** – A record that has an edge to it and comes earlier in the order. An edge that points back in the order belongs to a loop that the order has already broken, and is left out. So every edge points forward in the order, and the graph has no cycle.
- **The previous delete of its chain** – The deploy cleanup chains the records that it cannot order. `destroy` chains the members of each deploy unit. The members of a chain are deleted one at a time, in the order.

A failure travels along these edges differently:

| Edge | When the earlier delete failed or was blocked |
| :--- | :--- |
| The earlier record depends on this one | This record is blocked, and is not deleted |
| Chain only | This delete runs |

A node catches the failure of its own delete and returns it as an outcome, so `step.dag` never takes its fail-fast path for it. These errors still propagate and stop the run (`mustPropagate` in `packages/reconciler/src/durable/graph.ts`):

- `InfrastructureError`, so that the execution is delivered again.
- `DeploymentHoldLostError`. Nodes that have not started run no step, and a running node starts no new step.
- `WorkflowCancelledError`.
- `VersionConflict`, the failed write of a state record.

After the graph, `throwIfFailed` reports the outcomes. If a single delete failed and none was blocked, it throws the error of that delete unchanged. Otherwise it throws a `ResourcesFailedError` that lists every failed record with its message, and every blocked record with the deletes it waited for. The error keeps only messages, so the durable runtime can record it whatever the nodes' errors hold.

`step.dag` passes `opts.concurrency` (default `DEFAULT_CONCURRENCY`, 10) as its limit of nodes with a live step. Each node's steps keep the keys they had before the graph, such as `notation:orphans:<id>:*`. The outcomes are kept in a map that each node writes only its own entry of, and that is read after `step.dag` returns. Node values are not recorded, so a later delivery rebuilds them by replaying the nodes.

`instantiateRecord` runs one at a time across nodes, because `collectResourceGraph` allows only one active collection.

### Durable Stores

`packages/reconciler/src/durable/stores.ts` defines two Valibot-backed stores prefixed with `notation/` so they never collide with application stores on a shared `StoreClient`:

- **`notation/resource-state`** – `resourceStateStore`, initialized to `null` per `${encodeURIComponent(deploymentId)}:${resourceId}`. Both the record and `retired[]` entries use `v.objectWithRest` so driver fields survive reads and writes.
- **`notation/deployment-hold`** – `deploymentHoldStore`, initialized to `{ holder: null }` per `deploymentId`. `holder` is `{ executionId, expiresAt }`, or a string written before leases.

### Conditional State Sessions

`openStateSession` (`packages/reconciler/src/durable/reconcile.ts`) reads `opts.state.snapshot(resource.id)` under `persisted-record`. It returns a `ResourceStateSession` whose `persist` and `remove` generators mutate `resourceStateStore` against a mutable `SnapshotRef`:

- **Compare-and-set writes** – `persist` calls `store.updateFrom` and `remove` calls `store.deleteFrom` against `ref.current` (`instanceId` + `version`). Each write updates `ref.current` and throws `VersionConflict` if `!result.updated` or `!result.deleted`.
- **Retired record preservation** – `persist` keeps `current.state?.retired` when `next.retired === undefined` and strips empty arrays via `withoutEmptyRetired`. `assertNoRetired` rejects any `null` write or `remove` while retired instances exist.

### Registered Error Classes

`packages/reconciler/src/durable/errors.ts` registers custom error constructors with `registerErrorClass` so `instanceof` checks survive journal replay across process restarts:

- **`VersionConflict`**
- **`ResourceOperationPendingError`**
- **`ResourceNotFoundError`**
- **`ResourceAlreadyExistsError`**
- **`ValueValidationError`**
- **`SchemaStructureError`**
- **`ResourceTypeChangedError`**
- **`ResourceCycleError`**
- **`ResourcesFailedError`**

## Step Key Taxonomy

Every persisted step key and effect ID in `packages/reconciler/src/durable/index.ts` is part of the durable replay contract. Scopes URI-encode resource IDs so `:` delimiters stay unambiguous, while `state:` keys carry raw resource IDs because store handles outlive their opening scope.

### Workflow Step Keys

Top-level workflow steps use the `notation:` prefix:

| Key | Description |
| :--- | :--- |
| `notation:providers` | `@notation/core` provider package list |
| `notation:providers:<package>:emit` | Provider package load failure warning |
| `notation:validate` | Pre-hold overrides and known-param check |
| `notation:overrides` | Post-hold override re-validation |
| `notation:recorded-outputs` | Initial `~state` reference snapshot |
| `notation:hold:inspect:<n>` | Read of the hold record in acquire attempt `<n>` |
| `notation:hold:now:<n>` | Clock reading in acquire attempt `<n>` |
| `notation:hold:acquire:<n>` | Compare-and-set that takes the hold in attempt `<n>` |
| `notation:hold:wait:<n>` | Wait for the holder to change or its lease to end, in attempt `<n>` |
| `notation:hold:emit:*` | `reconciler.hold.waiting` delivery |
| `notation:hold:release` | Hold release on completion or failure |
| `notation:deploy:<id>:*` | Single-unit reconciliation scope |
| `notation:deploy:<id>:placeholder:*` | Cycle first-pass placeholder scope |
| `notation:deploy:<id>:settle:<n>:*` | Cycle settle pass `<n>` scope |
| `notation:destroy:<id>:*` | Declared resource destroy scope |
| `notation:cleanup` | `step.dag` of the deletes of deploy's cleanup or of destroy |
| `notation:orphans:list` | State list read for deploy's cleanup or destroy |
| `notation:orphans:<id>:*` | Orphan delete scope |
| `notation:retired:<id>:*` | Retired instance cleanup scope for code records |

### Operation Step Keys

Scoped operation steps execute inside the enclosing resource, cycle, or sweep scope:

| Key | Description |
| :--- | :--- |
| `*:persisted-record` | Initial snapshot read in `openStateSession` |
| `*:params` | Cached `getParams` evaluation |
| `*:physical-names` | Generated `physicalName` values |
| `*:drift-read:*` | Drift-check read scope |
| `*:output-read:*` | Post-noop missing-output read scope |
| `*:create:find` | Pre-create find lookup |
| `*:create:existing` | Existing key lookup after `ResourceAlreadyExistsError` |
| `*:create:remote:effect:<n>` | Single create attempt effect |
| `*:create:takeover:read:*` | Remote read during resource takeover |
| `*:taken-over:*` | Post-takeover decision and reconciliation |
| `*:remote:attempt:<n>` | Single read, update, or delete attempt |
| `*:remote:retry-delay:<n>` | Durable sleep between pending attempts |
| `*:delete:find` | Find lookup when deleting a `"creating"` record |
| `*:dependents` | State scan for `deleteTakesDependents` |
| `*:retired:<n>:*` | Delete of retired instance `<n>` |
| `*:replace:dependents:*` | Blocking dependent deletion cascade |
| `*:replace:delete:*` | Delete-first replacement deletion half |
| `*:replace:create:*` | Replacement create half |
| `*:replace:create:retired-at` | Timestamp when create-first replace retires old instance |
| `*:credentials:needed` | Check of producer credentials needing minting |
| `*:credential:<name>:rotate` | Proactive credential rotation |
| `*:credential-passed:<name>:passed` | `--credential` env value validation and version |
| `*:source-read:read` | Credential source read and warnings |
| `*:emit:<event>[:<operation>:<status>]` | Event delivery checkpoint |

Retired instances under `*:retired:<n>:*` are deleted oldest first.

### State Write Keys

Conditional state writes use `state:` keys constructed by `stateKey` in `reconcile.ts`:

| Key | Description |
| :--- | :--- |
| `state:persist:<id>` | Conditional create or update |
| `state:persist:<id>:creating` | Pre-create `"creating"` record write |
| `state:persist:<id>:taken-over` | Post-takeover `"create"` record write |
| `state:persist:<id>:restored` | Restored record or `null` after failed create |
| `state:persist:<id>:retired:<n>` | Removal of retired instance `<n>` from `retired[]` |
| `state:persist:<id>:credential:<version>` | Recorded new credential version marker |
| `state:delete:<id>` | Conditional store deletion |
| `state:<write>:<id>[:<stage>]:settle:<n>` | Write during cycle settle pass `<n>` |
| `state:<write>:<id>[:<stage>]:after-takeover` | Write following a takeover |
| `state:<write>:<id>[:<stage>]:credentials:<v>` | Write during credential refresh |
| `state:delete:<id>:replace:<replaced id>` | Blocking dependent removal for `<replaced id>` |

Failed create restoration (`state:persist:<id>:restored`) writes `null` when no prior record existed, and `:after-takeover` suffixes nest per takeover.

### Create Effect IDs

Each create attempt runs via `step.effect` using a deterministic `effectId` formed by `createEffectId`:

```txt [Effect ID format]
notation:create:<encodedExecutionId>:<encodedResourceId>:<attempt>
```

If a create takes over an existing resource, `reconcileTakenOver` appends `/taken-over` to `shared.executionId` (`<executionId>/taken-over`). Recursive takeovers nest `/taken-over` so replacement creates in the same execution never collide on `effectId`.

## Scoped Execution

Reusable operations avoid step key collisions across call sites through `scopeStep` and `durableEmitter` (`packages/reconciler/src/durable/step.ts`).

### Step Scoping

`scopeStep(step, prefix, stateKey?)` wraps a `DurableStep` into a `DurableStepRunner`:

```ts [packages/reconciler/src/durable/step.ts]
export function scopeStep(
  step: DurableStep,
  prefix: string,
  stateKey?: string,
): DurableStepRunner {
  const scoped = (key: string) => `${prefix}:${key}`;

  return {
    run: (key, fn) => step.run(scoped(key), fn),
    effect: (key, descriptor) => step.effect(scoped(key), descriptor),
    delay: (key: string, ms: number) => step.delay(scoped(key), ms),
    store: step.store,
    stateKey,
    scope: (nested: string, nestedStateKey = stateKey) =>
      scopeStep(step, scoped(nested), nestedStateKey),
  };
}
```

Nested `scope()` calls prepend prefixes and inherit `stateKey` unless overridden. When `openStateSession` calls `persist` or `remove`, `stateKey()` appends `:${step.stateKey}` so writes across `settle:<n>`, `replace:<replaced id>`, and `after-takeover` stay distinct in the journal.

### Event Checkpointing

`durableEmitter(step, emit)` checkpoints every emitted `ReconcilerEvent` inside `step.run`:

- **Deterministic keys** – `reconciler.operation.lifecycle` uses `emit:reconciler.operation.lifecycle:<operation>:<status>`; all other events use `emit:<event>`. Enclosing scopes separate multiple operations.
- **Duplicate tolerance** – If a process crashes after `emit(event)` returns but before the step commits, replay invokes `emit` again. Subscribers must tolerate duplicate delivery.

## Cycle Reconciliation

`reconcileCycle` (`packages/reconciler/src/durable/cycle.ts`) converges mutually dependent resources across a bounded number of passes.

### Placeholder Initialization

In pass 1 over `cycle.members`, non-placeholder members reconcile under `notation:deploy:<id>`. Placeholders run `checkPlaceholder` under `notation:deploy:<id>:placeholder:check`:

1. **Snapshot and type check** – `checkPlaceholder` opens a state session and repeats `assertSameType`.
2. **Existing placeholder handling** – For non-`"creating"` records, `checkPlaceholder` calls `setRecordedOutput` and runs `readDriftOperation` when `(opts.driftDetection ?? true) && resource.read`. Unless `driftRead?.kind === "absent"`, it stores `driftRead` in `kept`.
3. **Placeholder creation** – Missing, `"creating"`, or absent placeholders reconcile under `notation:deploy:<id>:placeholder` with `excludeContributionsFrom: members`, leaving out cycle contributions and cycle `dependsOn` edges.

When `opts.dryRun` is true, `reconcileCycle` skips the settle loop. It reconciles only `kept` placeholders once under `settle:1` with `driftDetection: false` and their cached `driftRead`.

### Settle Loop Bounds

After the first pass, `reconcileCycle` computes the pass budget:

```ts [packages/reconciler/src/durable/cycle.ts]
passes += Math.max(2, cycle.members.length);
```

Here `passes` already includes `+1` for every `"replace"` or `"drift-replace"` decision intercepted by `onDecision`. A cycle of `N` members receives at least `2` settle passes and at most `Math.max(2, N) + replaces` passes.

Each pass runs `reconcileResource` with full params under `settle:<pass>` (`driftDetection: false`, `quietNoop: !first`) and collects `changedOutputs(resource, before)` via `resource.toState(...)`. The loop exits when `changed.length === 0 && incomplete.size === 0`, or throws `ResourceCycleError` naming unsettled outputs if the budget expires.

### Incomplete Contribution Tracking

When a delete-first replacement inside a cycle deletes blocking dependents, `replacedWithout(cycle, resource, deleted)` finds cycle peers that `resource` depends on strictly via contributions and that are either `resource` itself or in `deleted`.

If `placeholderParamsBlocker(resource, without)` returns `undefined`, `reconcileCycle` adds `resource` to `incomplete` and creates the replacement without those contributions. A later settle pass restores them and deletes `resource` from `incomplete`.

### Double-Creation Guard

Every create effect ID depends on `(executionId, resourceId, attempt)`. Creating or replacing the same cycle member twice in one execution would hit the first create's cached effect ID instead of executing.

`reconcileCycle` tracks `created` across all passes and throws `recreateError` (`ResourceCycleError`) in `onDecision` if a resource hits `create`, `drift-recreate`, `replace`, or `drift-replace` twice. The error distinguishes replacements caused by changing cycle outputs from re-creates caused by cascading deletes.

## Pending Operation Retries

Cloud operations that have not converged throw `ResourceOperationPendingError`, which `retryPending` (`packages/reconciler/src/operations/operation.pending.ts`) translates into non-blocking durable waits.

### Retry Loop

`retryPending` exports `DEFAULT_MAX_OPERATION_ATTEMPTS = 30` and validates that `maxAttempts` is a positive integer (throwing `RangeError` otherwise). On each iteration `n` from `0` to `maxAttempts - 1`:

1. **Attempt execution** – Invokes `yield* attempt(n, context)`.
2. **Pending interception** – Catches `ResourceOperationPendingError`, saves `error.callbackContext`, and if `n + 1 < maxAttempts`, yields `step.delay(\`${key}:retry-delay:${n}\`, error.retryAfterMs)`.
3. **Exhaustion failure** – Rethrows non-pending errors immediately, or throws `PendingAttemptsExhaustedError` (message `... after ${maxAttempts} attempts`, `cause` and `pending` set to the last pending error) once `maxAttempts` are exhausted. `createResourceOperation` turns it into `ResourceCreationUnknownError` when the last attempt carried a `callbackContext`; see [Recovery](./recovery.md#record-restoration).

### Callback Context

Providers pass opaque progress cursors or polling tokens in `ResourceOperationPendingError.callbackContext`. `retryPending` passes `error.callbackContext` as the second argument to `attempt(n + 1, context)` so long-running operations resume polling without blocking a Node process.

### Error Scrubbing

`runPendingOperation` (`packages/reconciler/src/operations/operation.pending.ts`) wraps each `attempt` in `step.run(\`${key}:attempt:${n}\`, ...)`. It passes rejections through `scrubError(error)` so registered secret strings are stripped before persisting to the step journal.

## Deployment Hold

`packages/reconciler/src/durable/deployment-hold.ts` serializes workflows targeting the same `deploymentId` using `deploymentHoldStore`. The hold is a lease: the record names the holding execution and the time its lease ends.

```ts [packages/reconciler/src/durable/stores.ts]
holder: v.nullable(
  v.union([
    v.object({ executionId: v.string(), expiresAt: v.number() }),
    v.string(), // the format before leases, read as an expired lease
  ]),
),
```

Two parts keep the hold. The workflow acquires, checks and releases it, and the host process renews it with `keepDeploymentHold`. The workflow gets the host's `DeploymentHoldLease` as `opts.lease`. `withDeploymentHold` throws if the lease belongs to another execution or deployment.

### Hold Acquisition

`acquireDeploymentHold` can't wait with `hold.take`. `take` wakes only when the store changes, and a lease that expires writes nothing, so a run waiting in `take` for a crashed holder would never wake. Instead, it loops over attempts `n`:

```ts
const snapshot = yield* hold.get(`notation:hold:inspect:${n}`);
const now = yield* step.run(`notation:hold:now:${n}`, () => {
  if (lease.released) throw new DeploymentHoldLostError(deploymentId, executionId); // ← an aborted run
  return lease.clock();
}); // ← recorded, so a replay takes the same branch

if (holder === null || leaseEnd(holder) <= now) {
  const result = yield* hold.updateFrom(`notation:hold:acquire:${n}`, snapshot, (draft) => {
    draft.holder = { executionId, expiresAt: now + lease.duration };
  });
  if (result.updated) return hold;
  continue; // ← another run wrote the hold first
}

// first wait only: emit reconciler.hold.waiting
yield* hold.when(
  `notation:hold:wait:${n}`,
  (state) => holderId(state.holder) !== holderExecutionId,
  { deadline: leaseEnd(holder) }, // ← wakes when the lease it read runs out
);
```

- **Compare-and-set** – `updateFrom` fails if the record changed after the read. When several runs wait for the same crashed holder, the first write wins and the others read the new lease and wait again.
- **Timed wait** – `when` wakes when the holder changes (a release or another execution taking the hold), or at the `expiresAt` that the run read. A live holder has renewed by then, so the next attempt reads a later `expiresAt` and waits again.
- **Redelivery** – A delivery after an infrastructure error or a suspension replays the recorded `inspect`, `now` and `acquire` steps and returns the hold from the recorded `updateFrom`. The store's applied-steps ledger returns that result even if the process crashed between the write and its record. A new delivery never finds its own execution as the holder, because admission accepts only new execution IDs.
- **Released lease** – A run whose lease was released while it waited, such as after Ctrl-C in a host that goes on running it, fails with `DeploymentHoldLostError` in its next `now` step instead of taking the hold. The check runs inside the step, so a replay takes the same branch.
- **Journal growth** – Each wait behind a live holder adds three steps (`inspect`, `now`, `wait`), about one cycle per lease duration. A holder that runs for an hour adds about 200 steps, which a replay reads back without waiting.
- **Old format** – `leaseEnd` returns `0` for a string holder, so the first attempt takes it.
- **Waiting event** – `reconciler.hold.waiting` is emitted once per run under scope `notation:hold`, with `holderExecutionId`.

### Lease Renewal

The workflow can't renew its own lease. The runtime replays workflow code on each delivery, and between deliveries, such as during a `step.delay` for a retry, no workflow code runs. `keepDeploymentHold` runs in the host process instead:

- **Interval** – Every `DEPLOYMENT_HOLD_RENEW_INTERVAL` (15 s), it reads the record through the `StoreClient` and, if this execution is the holder, extends `expiresAt` to `clock() + DEPLOYMENT_HOLD_LEASE_DURATION` (60 s) with `updateFrom`. The write is not a workflow step.
- **Before acquisition** – The record doesn't name the execution yet, so the renewal does nothing.
- **Callers** – `runHoldingDeployment` (`packages/core/src/provisioner/workflows/hold-deployment.ts`), which `deployApp` and `destroyApp` use, calls it, passes the lease to `createNotationRouter`, and calls `lease.stop()` when the run ends. `NodeDurableRuntime.run` doesn't, because it runs any workflow with a router that is already built. It exposes `storeClient` for hosts that call `keepDeploymentHold` themselves.

### Lease Checks

`withDeploymentHold` gives `body` a step wrapped by `guardStep`, which calls `lease.assertHeld()` inside every `step.run` and inside the `perform` of every `step.effect`, except event delivery. This covers each step inside the hold, not only cloud operations. Because the check runs inside the step, a step that replays its recorded result skips it. `guardStep` also requires a string key on every `step.run`, because a step without a key is keyed by its call site, which would be inside `guardStep`.

`assertHeld()` resolves when the lease that this process last wrote has not expired by `lease.clock()`. Otherwise it renews, and throws `DeploymentHoldLostError` if the record no longer names this execution. A `null` holder counts as lost too: another execution took the hold and released it, and this run would otherwise apply the resource graph it loaded before that execution deployed. The lease records the loss, so later checks throw without a read.

`DeploymentHoldLostError` is registered with `registerErrorClass` and is terminal. In a `step.effect`, the check throws from `perform`, and the effect's own `failsOn` decides whether the runtime looks up its outcome. The create effect (`operation.create.ts`) fails on any error other than `ResourceCreationUnknownError`, so a lost hold fails it without a lookup.

`assertHeld()` runs before a step, not during it. A cloud call that is in flight when the lease is lost completes, and its state write is checked only by the record's version (`VersionConflict`).

### Hold Release

`withDeploymentHold` releases the hold under `notation:hold:release` when `body()` completes or throws a terminal error. The release clears `holder` only if it still names this execution, so a run that failed with `DeploymentHoldLostError` leaves the new holder alone. Two cases keep the hold:

- **Infrastructure error** – When `InfrastructureError.is(error)` is true, `withDeploymentHold` rethrows without releasing so the dispatcher can redeliver under the same hold.
- **Process stops** – A crashed process never reaches the release step. Its renewals stop, and the lease expires within 60 seconds.

On `SIGINT` or `SIGTERM`, the CLI aborts the `signal` passed to `deployApp` or `destroyApp`, which calls `lease.release()`. `release()` stops the renewal, marks the lease as lost so the next `assertHeld()` throws, and clears the record with a conditional write if this execution holds it. A re-run then starts at once. The CLI exits after the release, so the execution stays unfinished in `.notation/workflows.db`. In a long-lived host the runtime goes on running the execution until it fails with `DeploymentHoldLostError`, at its next `assertHeld()` or, if it was still waiting for the hold, at its next `notation:hold:now:<n>` step, and a runtime that the host supplied stays busy until then.
