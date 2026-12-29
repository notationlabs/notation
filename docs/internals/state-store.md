# State Store

Workflows always execute locally. Project config must select local SQLite, a managed or unmanaged remote store, or `false` for [stateless deployments](./durable-execution.md#stateless-deployment-execution).

## Managed store lifecycle

`loadProject()` serialises config imports inside a stateless graph collector. Only credential sources can register directly in that graph. Both remote modes require `state.token`. `stateTokenRef(state)` returns the supplied reference or the writable secret's `credentials.value`. `loadProject()` checks that the referenced resource belongs to the config graph. Service resources belong to a separate graph, not to config or the stateful application.

`notation state deploy` and `notation deploy` without a managed store URL use `NodeDurableRuntime.deployStore()`:

1. `store.declare({ app })` builds the endpoint without I/O. `endpoint.read()` returns the published URL, version and route status, or `undefined` if the store has not published a version. A pinned URL must match an enabled endpoint.
2. For a published store, `deployStore` requires the existing token. It authenticates against an enabled endpoint before upgrading. Ordinary `deploy` reuses that connection and stops here. Only `state deploy` can upgrade a store or repair an unpinned, disabled route.
3. `deployStore` collects `store.declare({ app, expect: found ?? null })` into a stateless graph and calls `run.deploy`. The [Cloudflare coordinator](./cloudflare-internals.md#state-coordinator) checks the expected version and route status before writing. For a new Worker, it [initialises the token](./secrets-engine.md#writable-credentials) after creation and before publication. A retry can finish an empty, owned Worker after waiting for Cloudflare to list any pending publication. Route repair verifies the existing code and bindings without uploading a version.
4. The CLI rejects a changed origin and retries the initial connection after provisioning for up to 90 seconds. It saves the verified URL in config when possible. App deployment reuses the open runtime; `state deploy` closes it and reports the URL.

Serialise store deployments externally. The stateless run takes no deployment lock. Pinned app commands skip provisioning. App teardown never sees the service graph.

## Local and Remote Backends

`NodeDurableRuntime.open(opts, signal?)` (`packages/core/src/provisioner/durable-runtime.ts`) selects the backend from `opts.deployment.state`:

| State config | Backend and lifecycle |
| :--- | :--- |
| `"sqlite"` | Opens local SQLite via `createSqliteDb` and `SqliteRuntime`, closing SQLite on `close()` |
| Managed or unmanaged store with `url` | Connects over WebSocket via `connectRemoteRuntime` from `@notation/durable/remote`, closing the remote runtime on `close()` |
| `false` | Opens no runtime and throws `Cannot open a runtime with state: false` |

The direct constructor accepts only local state. Embedded callers can omit `deployment.state` for SQLite compatibility; `parseConfig()` rejects omissions in project config. `open()` rejects unpinned stores rather than provisioning them.

### Local SQLite

For `state: sqlite()`, `NodeDurableRuntime` uses `opts.databasePath`, then `process.env.NOTATION_DATABASE_PATH`, then `filePaths.database()` (`.notation/workflows.db` under the project root). `projectRoot()` walks upward until it finds `notation.config.ts` or stops at `package.json`, unless overridden by `--config <path>` via `setConfigFile()`.

When opening the database with `node:sqlite` (`DatabaseSync`), `createSqliteDb` from `@notation/durable/sqlite/node` creates parent directories and sets SQLite concurrency pragmas:

```sql [SQLite]
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
```

Passing `databasePath: ":memory:"` creates an ephemeral in-memory database for tests.

### Remote State Runtime

For either remote mode, `NodeDurableRuntime.open(opts, signal)` connects as follows:

1. Rejects immediately if `signal?.aborted` is true or if `opts.databasePath !== undefined`.
2. Resolves `stateTokenRef(state)` via `statelessRun({ app, stage }).credential()` without deploying the source or consulting a fallback. The runtime rejects blank or multiline tokens and registers the value with `recordSecretValue` before connecting.
3. Builds the deployment-scoped endpoint `${state.url}/${encodeURIComponent(resolveDeploymentId(opts.deployment))}/locked` (the config parser already validated that `state.url` is an HTTPS origin with no path, credentials, or query string).
4. Retries `connectRemoteRuntime({ url, token })` with exponential backoff. The retry budget is seven seconds for `open()` and 90 seconds after provisioning. A newly deployed Worker can answer HTTP before accepting WebSockets, and `@notation/durable` only handles reconnects after the first handshake succeeds. If `signal` aborts while a handshake is resolving, `open()` closes the new connection and throws `signal.reason`.

`NodeDurableRuntime` stores either the SQLite handle or the `RemoteStoreRuntime` in `#connection`, exposes `this.clock = this.#runtime.clock` (so hold leases read store time rather than assuming the host clock matches a remote server), and closes `#connection` on `close()`.

For shared state, `planApp()` calls `NodeDurableRuntime.checkLocalCopy()` before planning. For deploy and destroy, `withDeploymentHold()` runs the check after acquiring the lock, so a waiting command sees the previous holder’s writes. It compares the records of the deployment in the local database, if the file exists, with those in the remote store (`packages/core/src/provisioner/local-copy.ts`).

Only a coordinator that checks the lock of a deployment has the path that ends in `/locked`. An older one refuses it, and the CLI asks the user to upgrade the store. A client that connects again during a deploy uses the same path, so it can't send its waiting writes to an older Worker.

## Store Tables

`@notation/durable` stores key-value state alongside step idempotency receipts and read waiters across three SQLite tables:

| Table | Purpose |
| :--- | :--- |
| `stores` | Stores one versioned JSON state row per `store_name` and `store_id` |
| `store_applied_steps` | Records step idempotency receipts for conditional store mutations |
| `store_waiters` | Tracks suspended `takeFromStore` readers and watched JSON paths |

### `stores` Table

Each logical store instance occupies one row in `stores`, identified by both `(store_name, store_id)` and a UUIDv7 `instance_id`:

```sql [SQLite]
CREATE TABLE IF NOT EXISTS stores (
  instance_id TEXT PRIMARY KEY,
  store_name TEXT NOT NULL,
  store_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  UNIQUE (store_name, store_id)
);
```

When any operation accesses a missing store, the client generates a fresh UUIDv7 `instance_id` via `createInstanceId()` at `version = 0` from `initial(id)`. Conditional writes (`commitStoreMutation`) and deletions (`commitStoreDeletion`) verify both `instance_id` and `version` inside a transaction:

- **Version compare-and-set** – `UPDATE stores SET version = $version, state = $state WHERE instance_id = $instanceId AND version = $expectedVersion` increments `version` by 1 and asserts `changes === 1`.
- **ABA protection** – Comparing `row.instance_id === expected.instanceId` prevents an ABA race where a store is deleted and recreated under the same `(store_name, store_id)` with an identical version.

### `store_applied_steps` Ledger

Workflow store mutations pass a `StoreStepId` (`{ executionId, stepKey }`) so replays never repeat a compare-and-set against a version that already moved forward:

```sql [SQLite]
CREATE TABLE IF NOT EXISTS store_applied_steps (
  store_name TEXT NOT NULL,
  store_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (store_name, store_id, execution_id, step_key)
);
```

Inside the same SQLite transaction as the `stores` update or deletion, `commitStoreMutation` and `commitStoreDeletion` check `store_applied_steps` first.

If a receipt exists for `(store_name, store_id, execution_id, step_key)`, the transaction returns `{ status: "already-applied", result }` without modifying `stores`. Receipts survive `deleteStore` and `commitStoreDeletion`, while unmatched `takeFromStore` evaluations are never recorded.

### `store_waiters` Table

When `takeFromStore` returns unmatched, the workflow suspends and registers a versioned read observation in `store_waiters`:

```sql [SQLite]
CREATE TABLE IF NOT EXISTS store_waiters (
  workflow_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  store_name TEXT NOT NULL,
  store_id TEXT NOT NULL,
  since_version INTEGER NOT NULL,
  read_paths TEXT NOT NULL,
  PRIMARY KEY (store_name, store_id, execution_id, step_key)
);
```

`registerWaiter` upserts the row and immediately wakes the waiter in the same transaction if the store is missing, its `instance_id` changed, or `row.version > waiter.sinceVersion`.

On every subsequent `commitStoreMutation`, `selectMatchingExecutionIds` checks all waiters for `(store_name, store_id)` where `since_version < version` and `storePathsIntersect(read_paths, changedPaths)` is true. Matching executions wake atomically.

## Notation Stores

The durable reconciler (`packages/reconciler/src/durable/stores.ts`) defines two named stores prefixed with `"notation/"`.

### `notation/resource-state`

`resourceStateStore` stores one nullable `ResourceRecord` per deployed resource (`initial: () => null`). Both the outer `resourceRecordSchema` and each entry in `retired` use Valibot's `v.objectWithRest(..., durableValue)`:

```ts [packages/reconciler/src/durable/stores.ts]
const resourceRecordSchema = v.objectWithRest(
  {
    id: v.string(),
    type: v.string(),
    provider: v.string(),
    kind: v.optional(v.literal("credential-source")),
    group: v.nullable(
      v.object({
        type: v.string(),
        id: v.string(),
        parents: v.array(v.object({ type: v.string(), id: v.string() })),
      }),
    ),
    config: durableRecord,
    params: durableRecord,
    output: durableRecord,
    dependsOn: v.optional(v.array(v.string())),
    pendingUpdate: v.optional(
      v.object({
        dependsOn: v.array(v.string()),
        fields: v.array(v.string()),
      }),
    ),
    pendingDelete: v.optional(v.boolean()),
    needsRead: v.optional(v.boolean()),
    lastOperation: v.picklist(["creating", "create", "update"]),
    lastOperationAt: v.string(),
    retired: v.optional(v.array(retiredInstanceSchema)),
  },
  durableValue,
);
```

[`pendingDelete`](./recovery.md#interrupted-deletes) marks a current instance whose delete may have succeeded.

`pendingUpdate` is set before an update and removed when its outcome is recorded. It is also set when destroy makes a retired instance the current one, as entries in `retired` do not record an interrupted update. `needsRead` means that a create or update succeeded and the read after it has not, so `output` has only the key, the sent params, credential markers and the outputs that the update could not change. See [Recovery](./recovery.md#unknown-update-outcomes).

Using `objectWithRest` instead of `v.object` preserves extra driver-persisted fields permitted by the `[key: string]: DurableValue` index signature on `StateNode` and `PersistedResourceState`.

`toStateNode(snapshot)` converts a `ResourceSnapshot` (`StoreSnapshot<ResourceRecord | null>`) into a `StateNode` (`packages/state/src/state.ts`) by merging `version` into `snapshot.state`, or returning `undefined` when `snapshot.state === null`.

During reconciliation, `persistResourceState` (`store.updateFrom`) and `removeResourceState` (`store.deleteFrom`) throw `VersionConflict` (`@notation/state`) if the store moved past the session's `snapshot`. `assertNoRetired` rejects record removal while `retired` is non-empty so superseded instances are never orphaned.

### `notation/deployment-hold`

`deploymentHoldStore` enforces mutual exclusion per deployment (`<app>:<stage>`). The record names the holding execution and the time its lease ends, in milliseconds since the epoch:

```ts [packages/reconciler/src/durable/stores.ts]
export const deploymentHoldStore = defineStore(
  "notation/deployment-hold",
  v.object({
    holder: v.nullable(
      v.union([
        v.object({ executionId: v.string(), expiresAt: v.number() }),
        // The format before leases: the ID of the holding execution. It is
        // read as an expired lease.
        v.string(),
      ]),
    ),
  }),
  { initial: () => ({ holder: null }) },
);
```

Every write to the record is conditional, so two runs never both take the hold:

| Writer | Write |
| :--- | :--- |
| `acquireDeploymentHold` (workflow) | `updateFrom` under `notation:hold:acquire:<n>`, when `holder` is `null` or its `expiresAt` has passed |
| `keepDeploymentHold` (host process) | `updateFrom` every 15 s, and before a change in the cloud if the last renewal was sent 30 s ago, that extends `expiresAt` to `clock() + 60_000`, only while `holder.executionId` is this execution |
| `withDeploymentHold` (workflow) | `update` under `notation:hold:release` that sets `holder` to `null` if it names this execution, on completion or a terminal error |
| `lease.release()` (host process) | `updateFrom` that sets `holder` to `null` if it names this execution, on `SIGINT` or `SIGTERM` |

The host uses `runtime.clock` to compare lease times. The shared coordinator sets the expiry itself. For acquisition, renewal and release on failure, see [Durable execution](./durable-execution.md#deployment-hold).

### `notation/deployment-target`

`deploymentTargetStore` keeps the AWS account and region of a deployment as `{ aws: { accountId, region } }`. `checkAwsStage()` (`packages/reconciler/src/aws-target.ts`) has the whole rule, and `blood/packages/cli/aws_target.blood` is its twin in Blood. The row counts only while the deployment has a record of an AWS resource, and an ARN in a record comes before it.

The planner calls `checkAwsStage()` before it reads a resource. `deploy` also checks before waiting for the hold. Under the hold, `holdAwsTarget()` checks the latest records and saves the row before either `deploy` or `destroy` changes a resource. The rule compares the region first, so a wrong region needs no request to AWS.

### Lock check

`guardChanges()` (`packages/reconciler/src/guard-changes.ts`) runs each operation of a resource with a check of the hold. The check runs before each `fetch` other than a `GET` or a `HEAD`, and wherever a resource calls `beforeChange()`. AWS clients check before mutating methods and, with the Smithy Node transport hook, before each non-GET, non-HEAD attempt. When the hook is unavailable they pass an abort signal instead. Docker commands other than `info` and 1Password item creation call the same hook. Outside a guarded operation, including ordinary stateless deploys, the hook does nothing. If the check throws `DeploymentHoldLostError`, the client skips the request.

A remote coordinator also checks the hold on each write to a record, in the transaction of the write, and sets `expiresAt` with its own clock. See [State coordinator](./cloudflare-internals.md#state-coordinator).

## State Backends

`StateBackend` (`packages/state/src/state.ts`) exposes a read-only interface (`get(id)` and `values()`) because all mutations must run inside checkpointed workflow steps.

### `DurableStateBackend`

`DurableStateBackend` (`packages/reconciler/src/durable/state-backend.ts`) wraps a `@notation/durable` `StoreClient` scoped to one `deploymentId`:

```ts [packages/reconciler/src/durable/state-backend.ts]
export class DurableStateBackend {
  readonly deploymentId: string;
  readonly #client: StoreClient;
  readonly #prefix: string;

  constructor(client: StoreClient, deploymentId: string) {
    this.deploymentId = deploymentId;
    this.#client = client;
    this.#prefix = `${encodeURIComponent(deploymentId)}:`;
  }

  storeId(resourceId: string) {
    return `${this.#prefix}${resourceId}`;
  }
}
```

Prefixing keys with `${encodeURIComponent(deploymentId)}:` keeps deployments disjoint inside a shared `notation/resource-state` table. Orphan cleanup in one deployment cannot read or delete another deployment's stores.

Calling `get(id)` or `snapshot(id)` reads `store(resourceStateStore, storeId(id)).get()`. Because `@notation/durable` initialises missing stores on first access, reading an uncreated resource inserts a `null`-state row, which `toStateNode` maps to `undefined`.

`values()` enumerates all store IDs with `listStores(resourceStateStore)`, filters by `#prefix`, fetches snapshots in parallel, and omits `null` entries.

### `MemoryStateBackend`

`MemoryStateBackend` (`packages/state/src/state.ts`) backs unit tests and offline plan simulation from an in-memory `Record<string, StateNode>` seed.

Initialisation and every `get()` or `values()` call deep-clone state via `structuredClone` so callers cannot mutate internal state through shared references. `values()` returns records sorted ascending by `id`.

## Runtime Admission

`NodeDurableRuntime` (`packages/core/src/provisioner/durable-runtime.ts`) coordinates local SQLite or remote store setup, execution admission, and isolated dispatch for a single workflow run.

Before starting `ExecutionDispatcher`, `run(router, opts)` calls `#admit(opts)` to register `{ executionId, workflowId, params: { ...params, deploymentId: this.deploymentId } }`:

| Condition | Behaviour |
| :--- | :--- |
| New execution ID | Admits with `"accepted"` and binds `deploymentId` and `workflowId` |
| Existing execution ID | Throws `ExecutionAdmissionError` with code `"EXECUTION_ID_CONFLICT"`, whatever the execution's workflow, deployment or status |
| Any other rejection | Throws `ExecutionAdmissionError` with the rejection's code |

An execution runs only once, so a run never resumes one. A caller that hits the conflict runs the workflow again with a new execution ID, which plans from persisted state.

After admission succeeds, `NodeDurableRuntime` starts `ExecutionDispatcher` with `concurrency: 1` and `filter: { executionIds: [opts.executionId] }`. Filtering claims strictly to `[opts.executionId]` ensures a process never picks up an unrelated execution in `.notation/workflows.db` or the remote coordinator store.
