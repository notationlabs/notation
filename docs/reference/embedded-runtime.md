# Embedded Runtime

Programmatic deployments, custom workflows, test harnesses, and state tools interact with Notation through `@notation/core`, `@notation/reconciler`, `@notation/reconciler/durable`, and `@notation/state`.

## Database configuration

`NodeDurableRuntime` and `withRuntime` (`@notation/core`) resolve the SQLite database path in this order:

1. Explicit `databasePath` option (`":memory:"` for an ephemeral in-memory database).
2. `process.env.NOTATION_DATABASE_PATH`.
3. Default project database path `.notation/workflows.db` under the directory containing `notation.config.ts`.

## State records

Persisted resource records and retired instances are typed in `@notation/state`:

```ts [TypeScript]
export type RetiredInstance = {
  config: DurableObject;
  params: DurableObject;
  output: DurableObject;
  dependsOn: string[];
  retiredAt: string;
};

export type StateNode = {
  version: number;
  id: string;
  type: string;
  provider: string;
  kind?: "credential-source";
  config: DurableObject;
  params: DurableObject;
  output: DurableObject;
  dependsOn?: string[];
  pendingUpdate?: { dependsOn: string[]; fields: string[] };
  needsRead?: boolean;
  lastOperation: "creating" | "create" | "update";
  lastOperationAt: string;
  retired?: RetiredInstance[];
  [key: string]: DurableValue;
};
```

Two state helpers accompany `StateNode` in `@notation/state`:

- **`isCreatingRecord(node)`** – Type guard returning `true` when `node?.lastOperation === "creating"` (an unfinished create written before attempting provider creation).
- **`VersionConflict`** – Error thrown when a conditional write or deletion detects that the backing store version advanced past the read snapshot.

## State backends

State backends implement read-only inspection; state mutations inside durable workflows go through versioned store steps so replays remain idempotent.

### `StateBackend`

`StateBackend` (`@notation/state`) defines the read interface shared by the planner, dashboard, and durable drivers:

```ts [TypeScript]
export interface StateBackend {
  get(id: string): Promise<StateNode | undefined>;
  values(): Promise<StateNode[]>;
}
```

### `DurableStateBackend`

`DurableStateBackend` (`@notation/reconciler/durable`) reads deployment-scoped records from a `@notation/durable` `StoreClient` (`notation/resource-state` store):

```ts [TypeScript]
export class DurableStateBackend implements StateBackend {
  readonly deploymentId: string;

  constructor(client: StoreClient, deploymentId: string);

  storeId(resourceId: string): string;
  get(id: string): Promise<StateNode | undefined>;
  snapshot(id: string): Promise<ResourceSnapshot>;
  values(): Promise<StateNode[]>;
}
```

`storeId(resourceId)` namespaces records as `${encodeURIComponent(deploymentId)}:${resourceId}`. Calling `snapshot(id)` returns the versioned `StoreSnapshot<ResourceRecord | null>` (`state: null` at `version: 0` when absent).

### `MemoryStateBackend`

`MemoryStateBackend` (`@notation/state`) provides an in-memory `StateBackend` for planning, testing, and tooling:

```ts [TypeScript]
export class MemoryStateBackend implements StateBackend {
  constructor(initialState: Record<string, StateNode> = {});

  get(id: string): Promise<StateNode | undefined>;
  values(): Promise<StateNode[]>;
}
```

The constructor and every read deep-clone records via `structuredClone` so external mutations cannot corrupt backend state. `values()` returns records sorted lexicographically by `id`.

## Resource registry

`createResourceRegistry` (`@notation/core`, `@notation/reconciler`) maps `ResourceType` strings to `ResourceClass` constructors for orphan deletion and `blocksDeleteOf` checks when classes are not present in the current infrastructure graph:

```ts [TypeScript]
export type ResourceRegistry = Map<ResourceType, ResourceClass<any, any, any>>;

export function createResourceRegistry(
  entries?: Iterable<ResourceClass<any, any, any>>,
): ResourceRegistry;

export function mergeResourceRegistries(
  ...registries: (ResourceRegistry | undefined)[]
): ResourceRegistry;

export function resolveResourceClass(
  registry: ResourceRegistry,
  type: ResourceType,
): ResourceClass<any, any, any> | undefined;
```

`mergeResourceRegistries` merges registries left to right so later entries override earlier ones; resources declared in code always take precedence over supplied registries.

## Durable runtime

`NodeDurableRuntime` (`@notation/core`) manages a SQLite-backed or remote durable execution engine scoped to one `<app>:<stage>` deployment:

```ts [TypeScript]
export type NodeDurableRuntimeOptions = {
  deployment: Pick<Deployment, "app" | "stage" | "state">;
  databasePath?: string;
  logger?: Logger;
  leaseDuration?: number;
};

export type RunWorkflowOptions = {
  workflowId: string;
  executionId: string;
  params?: Record<string, DurableValue>;
};

export class NodeDurableRuntime {
  readonly deployment: DeploymentIdentity;
  readonly deploymentId: string;
  readonly state: DurableStateBackend;
  readonly storeClient: StoreClient;
  readonly clock: () => number;

  static open(
    opts: NodeDurableRuntimeOptions,
    signal?: AbortSignal,
  ): Promise<NodeDurableRuntime>;

  static deployStore(
    deployment: DeploymentIdentity,
    store: ManagedStateStore,
    command: "deploy" | "state deploy",
  ): Promise<{ url: string; runtime: NodeDurableRuntime; getToken: () => string }>;

  constructor(opts: NodeDurableRuntimeOptions);

  run(router: WorkflowRouter, opts: RunWorkflowOptions): Promise<unknown>;
  execution(executionId: string): Promise<ExecutionRecord | PrunedExecutionRecord | undefined>;
  close(): void;
}
```

Key runtime behaviours:

- **Local state** – Both the constructor and `open()` accept `state: sqlite()`. Only embedded callers can omit `deployment.state`; project config requires it. Neither opens a runtime for `state: false`.
- **Managed stores** – Pass `"deploy"` to find or create the [service](../core/state.md#remote-state-managed-cloudflare-store). Only `"state deploy"` can upgrade it. Save the verified URL and close the returned runtime when done. `getToken()` returns the **plaintext** token accepted by the store. Keep it out of logs and state.
- **Remote connections** – `open()` requires a URL and rejects `databasePath`. It calls `loadStateToken(deployment, state)` to read the configured source without running a writer. `stateToken(value)` rejects blank or multiline tokens. Only `deployStore()` can initialise a writable token for a new store.
- **Coordinator version** – The WebSocket path is `/<encoded deploymentId>/locked`, including on reconnect. Only the check before an upgrade uses the old path without `/locked`. The initial connection has a retry budget of seven seconds, or 90 seconds after publication. Even read-only clients require an [upgraded coordinator](../cli/state-deploy.md#upgrade-the-runtime).
- **Deployment key** – `deploymentId` resolves to `${app}:${stage}` (validated via `assertNameSafe`).
- **Store clock** – `clock` exposes the active backend's clock (`SqliteRuntime.clock` or `RemoteStoreRuntime.clock`) so `keepDeploymentHold` measures lease expiry in store time.
- **Single active run** – `run()` throws if another workflow is already running on the same `NodeDurableRuntime` instance.
- **Admission checks** – Before dispatching, `run()` admits `executionId` with `{ ...params, deploymentId }`. An ID that already names an execution, whatever its workflow, deployment or status, throws `ExecutionAdmissionError` with code `EXECUTION_ID_CONFLICT`. Each run needs a new execution ID.
- **Store client** – `storeClient` is the `StoreClient` of the runtime's local database or remote connection. A host that builds the router itself, without `runHoldingDeployment`, passes `storeClient` and `clock` to `keepDeploymentHold` (see [Deployment holds](#deployment-holds)).
- **Delivery lease** – `leaseDuration` configures the dispatcher's lease on one delivery, in milliseconds. It is separate from the deployment hold's lease.
- **Closing** – `close()` closes the SQLite database or remote WebSocket connection and throws if a workflow is currently running.

### `withRuntime`

`withRuntime` (`@notation/core`) opens a `NodeDurableRuntime` via `NodeDurableRuntime.open()`, runs an async callback, and closes the runtime when it opened it:

```ts [TypeScript]
export async function withRuntime<T>(
  opts: {
    deployment?: NodeDurableRuntimeOptions["deployment"];
    signal?: AbortSignal;
    runtime?: NodeDurableRuntime;
    databasePath?: string;
  },
  fn: (runtime: NodeDurableRuntime) => Promise<T>,
): Promise<T>;
```

`withRuntime` throws if both `runtime` and `databasePath` are passed, if neither `runtime` nor `deployment` is passed, or if a supplied `runtime.deploymentId` does not match `deployment`. A caller-supplied `runtime` stays open after `fn` finishes.

## Workflow routing

`createNotationRouter` (`@notation/core`) returns a router with the `deploy` and `destroy` workflows. `deployApp` and `destroyApp` use this router. The router takes only what the host gives it:

```ts [TypeScript]
export type NotationRouterOptions = {
  resources: BaseResource[];
  state: DurableStateBackend;
  lease: DeploymentHoldLease;
  registry?: ResourceRegistry;
  emit?: ReconcilerEventEmitter;
};

export type NotationRunOptions = {
  dryRun?: boolean;
  maxOperationAttempts?: number;
  concurrency?: number;
};

export type DeployRunOptions = NotationRunOptions & {
  driftDetection?: boolean;
  overrides?: Overrides;
};

export function createNotationRouter(
  opts: NotationRouterOptions,
): NotationRouter;
```

The options of a run go in the execution's params. They are saved with the execution, and each delivery of the execution reads them from the execution record. An option that is not set gets its default value: `dryRun: false`, `driftDetection: true` `maxOperationAttempts: 30` and `concurrency: 10`. The workflows fill in the defaults when they read the params, so an execution whose params have no options runs with the defaults. `deployApp` and `destroyApp` also fill in the defaults before they admit an execution, with `resolveDeployRunOptions` and `resolveRunOptions` (`@notation/core`), so the saved params show the values that the execution runs with. A host that passes its options as they are saves only the options that it set. The host must add `deploymentId` to the params when it admits an execution. `NodeDurableRuntime.run` does this. Each workflow throws if the params have no `deploymentId`, or if `deploymentId` is not the deployment of `state`. `createNotationRouter` throws if the deployment ID of `state` is not valid. Each workflow throws if `lease` belongs to another execution or deployment, so a router runs only the execution that its lease belongs to.

### `runHoldingDeployment`

A host that runs the router must keep the execution's lease on the deployment hold for as long as the execution runs (see [Keeping the lease](#deployment-holds-keeping-the-lease)). `runHoldingDeployment` (`@notation/core`) does that for the host: it calls `keepDeploymentHold`, builds the router from `createNotationRouter` with the lease, runs one new execution with `NodeDurableRuntime.run`, and calls `lease.stop()` when the run settles. `deployApp` and `destroyApp` call it too.

```ts [TypeScript]
export type RunHoldingDeploymentOptions = Omit<
  NotationRouterOptions,
  "state" | "lease"
> & {
  executionId: string;
  signal?: AbortSignal;
} & (
    | { runtime: NodeDurableRuntime; deployment?: NodeDurableRuntimeOptions["deployment"] }
    | { deployment: NodeDurableRuntimeOptions["deployment"]; databasePath?: string }
  ) &
  (
    | { workflowId: "deploy"; params?: DeployRunOptions }
    | { workflowId: "destroy"; params?: NotationRunOptions }
  );

export function runHoldingDeployment(
  opts: RunHoldingDeploymentOptions,
): Promise<unknown>;
```

This example uses `@notation/reconciler`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/reconciler")
```

For example, a host deploys the resources of `orders` in `prod` without drift detection:

```ts [TypeScript]
import { randomUUID } from "node:crypto";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";

const runtime = new NodeDurableRuntime({
  deployment: { app: "orders", stage: "prod" },
});

try {
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry(extraClasses),
    workflowId: "deploy",
    executionId: randomUUID(), // a new ID for each run
    params: { driftDetection: false },
  });
} finally {
  runtime.close();
}
```

- **Runtime** – `runtime`, `deployment` and `databasePath` work as in [`withRuntime`](#durable-runtime-withruntime). A runtime that `runHoldingDeployment` opens for `deployment` closes when the execution ends. The router's `state` is the runtime's `state`, and `keepDeploymentHold` receives `runtime.clock`.
- **Params** – `runHoldingDeployment` saves `params` as they are. An option that is not set runs with its default value, and to save the defaults too, pass the params through `resolveDeployRunOptions` or `resolveRunOptions` first, as `deployApp` and `destroyApp` do.
- **Result** – The promise resolves with the result of `NodeDurableRuntime.run`, and rejects if the execution fails.
- **Abort** – When `signal` aborts, `runHoldingDeployment` releases the hold, and then rejects with the signal's reason. The execution isn't stopped: it fails at its next cloud operation, or when it would take the hold, because its lease is released. A supplied runtime stays busy until the execution has failed. The CLI aborts the signal of `deployApp` and `destroyApp` on SIGINT and SIGTERM, and exits after the rejection.

A host that builds the router itself calls `keepDeploymentHold` before `runtime.run`, passes `clock: runtime.clock` and the lease to `createNotationRouter`, and calls `lease.stop()` in a `finally`.

## Stateless deployments

Programmatic callers can run stateless deployments without opening a `NodeDurableRuntime`:

```ts [@notation/core & @notation/reconciler]
export function deployStatelessApp(opts: {
  deployment: Deployment;
  emit?: ReconcilerEventEmitter;
}): Promise<void>;

export function deployStateless(
  resources: BaseResource[],
  scope: NameScope,
  emit?: ReconcilerEventEmitter,
): Promise<void>;
```

- `deployStatelessApp` requires `deployment.state === false`, collects the graph with `getResourceGraph(entryPoint, { app, stage }, { mode: "stateless" })`, and delegates to `deployStateless`.
- `deployApp`, `destroyApp`, and `planApp` throw if `deployment.state === false`.
- `deployStateless` checks that every resource has a stateless driver, rejects external dependencies and cycles (`ResourceCycleError`), deploys resources sequentially in topological order, loads each credential source at most once per call, and emits `reconciler.deploy.decision` events (`"create"`, `"update"`, or `"noop"`).

## Deployment holds

`durable.deploy` and `durable.destroy` acquire an exclusive hold in the `notation/deployment-hold` store per `deploymentId`. The hold record names the holding execution and the time its lease ends, in milliseconds since the epoch:

```ts [TypeScript]
type DeploymentHoldState = {
  holder: { executionId: string; expiresAt: number } | string | null;
};
```

A `holder` that is a string is a hold written before leases. The workflow reads it as an expired lease and takes the hold without waiting.

### Keeping the lease

The workflow takes the hold, but it can't renew it: the runtime replays workflow code on each delivery, and between deliveries (a provider delay, a retry backoff) no workflow code runs. So the host process renews the lease with `keepDeploymentHold` (`@notation/reconciler/durable`):

```ts [TypeScript]
export function keepDeploymentHold(params: {
  storeClient: StoreClient;
  deploymentId: string;
  executionId: string;
  duration?: number; // default DEPLOYMENT_HOLD_LEASE_DURATION, 60_000
  renewInterval?: number; // default DEPLOYMENT_HOLD_RENEW_INTERVAL, 15_000
  clock?: () => number; // default Date.now
}): DeploymentHoldLease;

export type DeploymentHoldLease = {
  readonly deploymentId: string;
  readonly executionId: string;
  readonly duration: number;
  readonly clock: () => number;
  readonly released: boolean; // set by release(); a waiting run then never takes the hold
  readonly lost: boolean;
  assertHeld(): Promise<void>;
  renew(): Promise<void>;
  changeSignal(): AbortSignal;
  stop(): Promise<void>;
  release(): Promise<void>;
};
```

Start `keepDeploymentHold` before dispatch and pass `runtime.clock`. The timer renews only while the record names this execution. The shared coordinator sets expiry on its own clock, 60 seconds after acquisition or renewal. Keep the default duration for shared state.

| Method | When to use it |
| :--- | :--- |
| `assertHeld()` | Before a change. Renews if half the lease duration has elapsed since sending the last confirmed renewal. |
| `renew()` | After acquisition, to check ownership and extend the lease immediately. |
| `changeSignal()` | After `assertHeld()`, for clients that retry internally. The signal aborts on loss or when confirmation goes stale. |
| `stop()` | At shutdown. Invalidates the local lease and waits for any renewal in flight. Leaves the record to expire. |
| `release()` | To cancel. Invalidates the lease and clears the record if this execution still owns it. |

### Checking the lease

Once the execution loses the hold, later checks throw `DeploymentHoldLostError`, even if the new owner has already released it. A request already sent can still take effect. The shared coordinator checks ownership in the transaction that changes a resource record.

The built-in workflows check the lease inside steps and guard provider calls. Hosts that run operations themselves can use `guardChanges(lease.assertHeld, operation, lease.changeSignal)` from `@notation/reconciler`. This installs the check for the duration of the operation, including asynchronous calls. See [checks in provider code](./resource-sdk.md#lifecycle-operations-beforechange).

### Stopping a run

`deployApp` and `destroyApp` take a `signal` option. When the signal aborts, they call `lease.release()` and reject, so a re-run doesn't wait for the lease to expire. The CLI aborts it on `SIGINT` and `SIGTERM`:

```ts [TypeScript]
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());

await deployApp({ deployment, executionId, signal: controller.signal });
```

A run that is still waiting for the hold has nothing to release, so `release()` leaves the other execution as the holder. What happens to the execution next depends on the process:

- **The process exits** – The CLI exits after the rejection, so the execution stays unfinished in the database, as after a crash.
- **The process goes on running** – In a long-lived host, the runtime goes on running the execution, which fails with `DeploymentHoldLostError` at its next cloud operation, or, if it is waiting for the hold, once the hold is free, without taking it. A runtime that the host supplied stays busy until then, so `close()` throws until the execution has failed.

See [Deployment holds](../core/recovery.md#deployment-holds) for how a run waits for the hold and takes it.

## Upgrading Notation

**Notation does not promise that one version can continue an execution that another version started.** A deploy's journal holds the steps of the version that ran it, and a newer version can name and order its steps differently. For example, 0.33 added a step that writes the record of a create before the read-back, and a 0.32 journal has no such step.

`NodeDurableRuntime.run` never continues an earlier execution: it admits a new execution ID and delivers only that one. So `deployApp`, `destroyApp` and the CLI always start fresh after an upgrade, from the state that the old version left (see [Recovery](../core/recovery.md#upgrading-notation-after-an-interrupted-run)).

If you run your own dispatcher, let workers finish their executions before upgrading, or route unfinished executions to workers running the version that started them. For shared state, [upgrade the coordinator](../cli/state-deploy.md#upgrade-the-runtime) before admitting new work.
