# Architecture

Notation separates authoring, compilation, planning, and durable state execution across focused workspace packages backed by `@notation/durable`. Package boundaries and singleton invariants keep deploy-time and runtime artifacts isolated without cross-copy corruption.

## Package dependency graph

Dependencies flow upward from shared utilities and resource primitives through compilation, reconciliation, orchestration, and CLI tooling:

```mermaid [package dependency graph]
flowchart TD
  CLI["@notation/cli"] --> BUILD["@notation/build"]
  CLI --> CORE["@notation/core"]
  CLI --> DASH["@notation/dashboard"]
  BUILD --> CORE
  BUILD --> RES["@notation/resource"]
  STD["@notation/std"] --> CORE
  STD --> RES
  STD --> UTILS["@notation/utils"]
  CORE --> DURABLE["@notation/durable (0.11.0)"]
  CORE --> RECON["@notation/reconciler"]
  CORE --> RES
  CORE --> STATE["@notation/state"]
  CORE --> UTILS
  RECON --> DURABLE
  RECON --> RES
  RECON --> STATE
  RECON --> UTILS
  DASH --> STATE
  STATE --> RES
  RES --> UTILS
```

### Workspace packages

Packages layer upward from shared primitives to execution, compilation, and tooling:

| Package | Purpose |
| :--- | :--- |
| `@notation/utils` | Secret scrubbing and low-level helpers with no workspace dependencies |
| `@notation/resource` | Resource primitives, graph collection, refs, derived values, and naming |
| `@notation/state` | `StateNode` schema, `StateBackend` interface, and concurrency conflict types |
| `@notation/durable` | External durable workflow engine, SQLite runtime, and remote WebSocket store runtime |
| `@notation/reconciler` | Graph ordering, planning, credential resolution, and durable workflows |
| `@notation/core` | Config loading, graph orchestration, `NodeDurableRuntime`, and provisioner workflows |
| `@notation/build` | JSDoc marks, AST analysis, module classification, Rolldown plugins, and `Bundle` |
| `@notation/std` | Standard file/zip resources, credential sources, and change tracking |
| `@notation/dashboard` | Fastify and React UI streaming `StateBackend.values()` over SSE |
| `@notation/cli` | `notation` CLI binary built on Commander, Rolldown, and Chokidar |

`@notation/durable` is pinned at `0.11.0` and used by `@notation/reconciler` and `@notation/core`. `@notation/reconciler` implements `createPlan` (see [Planner](./planner.md)), `deployStateless`, and `@notation/reconciler/durable` workflow generators (`durable.deploy`, `durable.destroy`). Provider packages (`@notation/aws`, `@notation/cloudflare`, `@notation/infisical`) sit above `@notation/resource` and `@notation/std`, with `@notation/aws` and `@notation/cloudflare` also depending on `@notation/core` and `@notation/build`.

## Compile-to-reconcile data flow

Every `plan`, `deploy`, and `destroy` invocation transforms source modules on disk, evaluates the compiled graph in Node, and reconciles either through durable state (local SQLite or a remote coordinator) or, when `state: false` is set, directly against live provider reads via `deployStateless`.

### Compilation

`compile({ entryPoint, files })` in `@notation/cli` (`packages/cli/src/compile.ts`) shares one `ModuleAnalyses` instance across two Rolldown passes:

1. **Infra pass (`compileInfra`)** – Bundles `infraEntry` (`"notation:infra-entry"`) with `infraEntryPlugin` and `infraPlugin` (`platform: "node"`, `sourcemap: true`) into `dist/`. Strips non-declaration runtime code and emits a sorted `DeclarationModule[]` list.
2. **Runtime pass (`compileRuntimeModules`)** – Filters `DeclarationModule` entries that define `entry`. Bundles each with `functionBuildOptions(module.platform)` and `runtimePlugin` into a single-file ESM artifact at `dist/<module path>/index.mjs`.

### Graph collection

`planApp`, `deployApp`, `deployStatelessApp`, `destroyApp`, and `generateGraph` call `getResourceGraph(entryPoint, scope, opts)` (`packages/core/src/orchestrator/graph.ts`):

```ts [packages/core/src/orchestrator/graph.ts]
return collectResourceGraph(
  async () => {
    await import(`${outFilePath}?${Date.now()}`);
  },
  { ...opts, scope },
);
```

Importing the compiled infra bundle with a cache-busting timestamp executes top-level `new` resource and `ResourceGroup` constructors against the active `ResourceCollection` in `@notation/resource`:

1. **Synchronous module evaluation** – Resources register into `collection.graph`. Wiring helpers such as `$lambda` and `$worker` register callbacks via `onEvaluationEnd`.
2. **End-of-evaluation queue** – Once `evaluate()` resolves, `collectResourceGraph` sets `collection.evaluationEnded = true` and drains `collection.endOfEvaluation` FIFO. Callbacks added during draining run at the tail.
3. **Validation drain and mode check** – `collectResourceGraph` awaits `Promise.all(collection.pendingValidations)`, checks that every collected resource matches `opts.mode ?? "stateful"` via `statelessDriver(resource)`, sets `collection.closed = true`, and returns `{ resourceGroups, resources }`.

`destroyApp` passes `{ declarationChecks: false }` so config validation issues on live declarations do not block teardown. `deployStatelessApp` passes `{ mode: "stateless" }`, and `generateGraph` (`notation viz`) passes `mode: state === false ? "stateless" : "stateful"`.

### Provider loading

`NodeDurableRuntime.open()` (`packages/core/src/provisioner/durable-runtime.ts`) opens either local SQLite (`NOTATION_DATABASE_PATH` or `filePaths.database()` with `createSqliteDb` and `SqliteRuntime`) or a remote store connection (`connectRemoteRuntime` from `@notation/durable/remote` when `deployment.state` is `{ url }`). It exposes a `DurableStateBackend` scoped to `deploymentId` (`<app>:<stage>`) and `clock` from the active runtime. `open()` rejects `state: false` because stateless deploys never open a durable runtime.

Before planning or reconciling stateful deployments, `loadPlanProviderRegistry` and `loadStateProviderRegistry` (`packages/core/src/provisioner/resource-registry.ts`) compare `StateNode` records against `graph.resources`. When an orphan or retired record's `type` is absent from code, the provisioner dynamically imports `<node.provider>/resources` to recover its `ResourceClass` for deletion.

### Durable reconciliation

Planning runs `createPlan` directly inside `withRuntime`. In contrast, `deployApp` and `destroyApp` build the router from `createNotationRouter` (`packages/core/src/provisioner/router.ts`) and run its `deploy` or `destroy` workflow with `NodeDurableRuntime.run`. The router takes the resources, the state backend, the deployment hold lease from `keepDeploymentHold`, the registry and the event emitter from the host. The options of a run (`dryRun`, `driftDetection`, `maxOperationAttempts` and `overrides`) are saved in the execution's params, so each delivery of the execution reads them from the execution record:

1. **Admission** – `NodeDurableRuntime.run` admits `opts.executionId` before starting `ExecutionDispatcher` (filtered strictly to `[opts.executionId]`). The runtime adds `deploymentId` to the params. The workflow checks that this `deploymentId` is the deployment of the router's state backend.
2. **Pre-hold validation (`notation:validate`)** – `durable.deploy` checks `--replace` and `--credential` hashes. It validates statically known params before acquiring any lock.
3. **Deployment hold (`withDeploymentHold`)** – Acquires the per-deployment lease, checks it before each step inside the hold, and re-checks overrides (`notation:overrides`). Snapshots recorded outputs (`notation:recorded-outputs`) so `StateRef` lookups see a consistent baseline, then calls each source class's `prefetch` in the `notation:prefetch` step. The step runs in each delivery until it has once succeeded. A delivery that replays it calls `prefetch` at the first `read` or `loadCredential` that runs.
4. **Apply graph** – `orderDeployUnits(resources)` groups strongly connected components into units, and `buildApplyGraph` gives each resource `decide`, `replace-delete` and `apply` nodes, which a `step.dag` runs up to the concurrency limit (default 10). A failure blocks only the resources that depend on the one that failed. The cleanup graph, which deletes orphans and retired instances, runs after every node has succeeded. See [Durable Execution](./durable-execution.md#apply-graph).

### Stateless reconciliation

When `deployment.state === false`, the CLI routes `deploy` to `deployStatelessApp` (`packages/core/src/provisioner/workflows/workflow.deploy.ts`) instead of opening `NodeDurableRuntime` or creating an execution ID. `deployStatelessApp` collects the graph in `"stateless"` mode and calls `deployStateless` (`packages/reconciler/src/stateless.ts`), which verifies all dependencies belong to the same graph, rejects cycles, and runs each stateless driver sequentially in topological order against live provider reads and writes. `deployApp`, `destroyApp`, and `planApp` throw if `deployment.state === false`. See [Stateless Deployment Execution](./durable-execution.md#stateless-deployment-execution).

## Single-copy invariants

Node monorepos and nested `node_modules` trees can accidentally install multiple copies of a package in one process, which breaks module-scoped registries unless guarded.

### Resource collection singleton

`collectResourceGraph` relies on a module-level `activeCollection` variable in `packages/resource/src/resource-collection.ts`. If a second copy of `@notation/resource` loaded, resources created through it would read `undefined` from their own `activeCollection` and vanish from the graph.

To fail immediately at import time, `resource-collection.ts` registers its module URL under `Symbol.for("@notation/resource/loaded")` on `globalThis`:

```ts [packages/resource/src/resource-collection.ts]
const loadedKey = Symbol.for("@notation/resource/loaded");

export function claimSingleCopy(url: string) {
  const registry = globalThis as { [loadedKey]?: string };
  const loaded = registry[loadedKey];
  if (loaded === undefined) registry[loadedKey] = url;
  else if (loaded !== url) {
    throw new Error(
      `Two versions of @notation/resource were detected at ${loaded} and ${url}. Please install one version (for example with npm dedupe).`,
    );
  }
}

claimSingleCopy((import.meta as ImportMeta & { url: string }).url);
```

Re-running `claimSingleCopy` with the identical `url` is a no-op; any distinct module URL throws immediately.

### Cross-copy symbol brands

Other packages tolerate multiple installed copies by storing state or identity brands under `Symbol.for(...)` keys rather than private symbols or `instanceof` checks:

| Key | Purpose |
| :--- | :--- |
| `Symbol.for("@notation/declaredIn")` | Attaches module provenance via `__notation_declaredIn` for `getDeclaredIn` |
| `Symbol.for("@notation/resource/OutputRef")` | Brands `OutputRef`, `CredentialRef`, and `StateRef` instances across copies |
| `Symbol.for("@notation/resource/Derived")` | Brands `Derived` computations created by `text`, `map`, and `all` |
| `Symbol.for("@notation/utils/secret-values")` | Shares the process-wide secret-scrubbing set on `globalThis` |

For per-collection provider state, `perCollection(key, create)` keys `activeCollection.stores` by string such as `"@notation/cloudflare/workers"`. Separate copies of a provider package share one store during graph evaluation.

### Structural type checks

Resource identification across package boundaries avoids `instanceof` on classes from separate package copies. `isBundle()` in `@notation/build/resources` checks `value?.type === "build/bundle/Bundle"` against `BundleLike`. This lets `lambda()` and `worker()` accept `Bundle` instances produced by another copy of `@notation/build`.
