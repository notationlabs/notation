# Embedded Runtime

Programmatic deployments, custom workflows, test harnesses, and state tools interact with Notation through `@notation/core`, `@notation/reconciler`, `@notation/reconciler/durable`, and `@notation/state`.

## Database configuration

`NodeDurableRuntime`, `withRuntime` and `readExecutionDeployment` (`@notation/core`) resolve the SQLite database path in this order:

1. Explicit `databasePath` option (`":memory:"` for an ephemeral in-memory database).
2. `process.env.NOTATION_DATABASE_PATH`.
3. Default project database path `.notation/workflows.db` under the directory containing `notation.config.ts`.

`readExecutionDeployment(executionId, opts?)` checks whether a file-backed database exists before opening it so lookups on undeployed projects do not create empty database files.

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

`NodeDurableRuntime` (`@notation/core`) manages a SQLite-backed durable execution engine scoped to one `<app>:<stage>` deployment:

```ts [TypeScript]
export type NodeDurableRuntimeOptions = {
  deployment: DeploymentIdentity;
  databasePath?: string;
  logger?: Logger;
  leaseDuration?: number;
};

export type RunWorkflowOptions = {
  workflowId: string;
  executionId: string;
  params?: Record<string, DurableValue>;
  assertResumable?: (saved: Record<string, unknown>) => void;
};

export class NodeDurableRuntime {
  readonly deployment: DeploymentIdentity;
  readonly deploymentId: string;
  readonly state: DurableStateBackend;

  constructor(opts: NodeDurableRuntimeOptions);

  run(router: WorkflowRouter, opts: RunWorkflowOptions): Promise<unknown>;
  execution(executionId: string): Promise<ExecutionRecord | undefined>;
  close(): void;
}
```

Key runtime behaviors:

- **Deployment key** – `deploymentId` resolves to `${app}:${stage}` (validated via `assertNameSafe`).
- **Single active run** – `run()` throws if another workflow is already running on the same `NodeDurableRuntime` instance.
- **Admission checks** – Before dispatching, `run()` admits `executionId` with `{ ...params, deploymentId }`. On `EXECUTION_ID_CONFLICT`, it verifies matching `workflowId` and `deploymentId`, rejects executions with `outcome.status === "failed"`, and runs `assertResumable?.(record.params ?? {})`.
- **Lease expiration** – `leaseDuration` configures the delivery lease TTL in milliseconds; resuming an execution after an ungraceful process kill waits up to this duration for the previous lease to expire.
- **Closing** – `close()` closes the SQLite connection and throws if a workflow is currently running.

### `withRuntime`

`withRuntime` (`@notation/core`) scopes a `NodeDurableRuntime` around an async callback and closes it automatically when it created the runtime:

```ts [TypeScript]
export async function withRuntime<T>(
  opts: {
    deployment?: DeploymentIdentity;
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
  registry?: ResourceRegistry;
  emit?: ReconcilerEventEmitter;
};

export type NotationRunOptions = {
  dryRun?: boolean;
  maxOperationAttempts?: number;
};

export type DeployRunOptions = NotationRunOptions & {
  driftDetection?: boolean;
  overrides?: Overrides;
};

export function createNotationRouter(
  opts: NotationRouterOptions,
): NotationRouter;
```

The options of a run go in the execution's params. They are saved with the execution, and a resume reads them from the execution record. An option that is not set gets its default value: `dryRun: false`, `driftDetection: true` and `maxOperationAttempts: 30`. The workflows fill in the defaults when they read the params, so an execution whose params have no options runs with the defaults. `deployApp` and `destroyApp` also fill in the defaults before they admit an execution, with `resolveDeployRunOptions` and `resolveRunOptions` (`@notation/core`), so the saved params show the values that the execution runs with. A host that passes its options as they are saves only the options that it set. The host must add `deploymentId` to the params when it admits an execution. `NodeDurableRuntime.run` does this. Each workflow throws if the params have no `deploymentId`, or if `deploymentId` is not the deployment of `state`. `createNotationRouter` throws if the deployment ID of `state` is not valid.

A host that resumes an execution must give the router the same resources.

```ts [TypeScript]
import { randomUUID } from "node:crypto";
import {
  NodeDurableRuntime,
  createNotationRouter,
  createResourceRegistry,
} from "@notation/core";

const runtime = new NodeDurableRuntime({
  deployment: { app: "orders", stage: "prod" },
});

const router = createNotationRouter({
  resources,
  state: runtime.state,
  registry: createResourceRegistry(extraClasses),
});

try {
  await runtime.run(router, {
    workflowId: "deploy",
    executionId: randomUUID(),
    params: { driftDetection: false },
  });
} finally {
  runtime.close();
}
```

`assertResumable(executionId, saved, given)` (`@notation/core`) throws when a resume passes a run option or overrides with another value than the saved one. An option that the resume does not pass is not checked. A run option that is missing from the saved params counts as its default value. `deployApp` and `destroyApp` call it from the `assertResumable` option of `NodeDurableRuntime.run`.

## Deployment holds

`durable.deploy` and `durable.destroy` acquire an exclusive hold in `notation/deployment-hold` per `deploymentId`. Crashed executions that will not be resumed leave the hold occupied until cleared with `clearDeploymentHold` (`@notation/reconciler/durable`):

```ts [TypeScript]
export type DeploymentHoldClearance =
  | { cleared: true; previousHolder: string }
  | { cleared: false; holder: string | null };

export async function clearDeploymentHold(params: {
  storeClient: StoreClient;
  deploymentId: string;
  fromExecutionId: string;
}): Promise<DeploymentHoldClearance>;
```

`clearDeploymentHold` clears the hold conditionally only when `holder === fromExecutionId`:

```ts [TypeScript]
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { clearDeploymentHold } from "@notation/reconciler/durable";

const db = createSqliteDb({ path: ".notation/workflows.db" });
const durableRuntime = new SqliteRuntime(db);

try {
  const result = await clearDeploymentHold({
    storeClient: durableRuntime.stores,
    deploymentId: "orders:prod",
    fromExecutionId: "abandoned-execution-id",
  });
} finally {
  db.close();
}
```

Verify that `fromExecutionId` is dead and will not be resumed before calling `clearDeploymentHold`; clearing an active holder allows concurrent mutations on the same deployment. See [Durable Execution](../internals/durable-execution.md).
