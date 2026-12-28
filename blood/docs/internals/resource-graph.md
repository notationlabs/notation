# Resource graph

Notation Deploy collects declarations, functions, service offers, and Durable Object namespaces inside `Infra.Program` before resolving service connections or dependency edges. A service can therefore be declared after a function that needs it. The output of a declaration program is a `notation.Manifest`.

## Collection lifecycle

`Infra.Program` in `blood/packages/notation/infra.blood` stores declaration state in a mutex-guarded `Run` struct, then finalizes the graph in `run_close()` via a `defer`:

```mermaid [Infra.Program collection lifecycle]
flowchart TD
  OPEN["run_open(app)"] --> DECL["declare() / add_function() / offer() / add_namespace() / check()"]
  DECL --> MODE{"NOTATION_CHECK == 1?"}
  MODE -- "yes" --> CHK["Write single CheckResult JSON"]
  MODE -- "no" --> CONN["connect()"]
  CONN --> EDGES["add_dependencies() per resource"]
  EDGES --> OUT{"problems empty?"}
  OUT -- "yes" --> MAN["Write Manifest JSON to stdout"]
  OUT -- "no" --> ERR["Write problems to stderr"]
```

When `NOTATION_CHECK` equals `"1"`, `run_close()` skips `connect()` and `add_dependencies()` and emits only the `CheckResult` produced during declaration replay for deferred checks or `map` callbacks.

## Manifest structure

`notation.Manifest` in `blood/packages/notation/manifest.blood` separates deployable resources from app functions so counts and wiring stay distinct:

| Field | Contents |
| :--- | :--- |
| `app` | Application name passed to `Infra.Program` |
| `stage` | Active stage from `NOTATION_STAGE` or `default_stage` |
| `stateless` | Enables stateless provider checks and skips shared state |
| `state` | Optional `SharedState` configuration for a managed or existing store |
| `resources` | Flat list of `notation.Resource` records with IDs, kinds, groups, and params |
| `functions` | App `Function` entries listing `path`, `needs`, `kind`, and main `resource` ID |
| `namespaces` | Durable Object namespace options keyed by namespace ID |

A single Lambda declaration contributes multiple resources under one `Group` such as `lambda:checkout`, its IAM role, policy, and log group. A Worker and its hosted Durable Objects can contribute several `Function` entries pointing at the same deployable Worker resource. Counting functions therefore differs from counting resource records.

Each `Resource` carries `depends_on`, optional `fixed_dependencies`, optional `collected`, `checks`, `dependencies` for named TypeScript provider dependencies, and optional `provider`, `driver`, `state_target`, `writer`, and `identity` fields.

## Service connection

`connect()` runs once all top-level declarations finish. It executes four phases in order:

1. Validate app-wide mode rules, duplicate IDs, and stateless identity requirements.
2. Match each entry in `function.needs` against registered `Offer` structs.
3. Run `arrange()` on every resource to order and merge collected parameters.
4. Run `missing_outputs()` to reject dangling references, invalid derivations, and duplicate Worker bindings.

Service matching normalizes each needed path with `outer_service(path)` and deduplicates by `function.resource/need`. A `DurableObject` function matches `"Worker"` offers because the Worker and its hosted objects share one set of bindings. For each matching `Contribution`, `connect()` calls `contribute_to()` targeting `function.resource` concatenated with `contribution.suffix`.

## Dependency recovery and relinking

`add_dependencies()` in `blood/packages/notation/infra.blood` builds sorted dependency lists from explicit `dependencies` entries and reference markers inside `params`:

| Field | Edges included |
| :--- | :--- |
| `depends_on` | Explicit `dependencies` plus references from every input of every parameter |
| `fixed_dependencies` | Explicit `dependencies` plus non-collected parameters and collected `base` values |

`add_dependencies()` populates `fixed_dependencies` only when `resource.collected` is non-empty. `add_edges()` scans values with `references(value, false)`, which ignores `$state` references because state references read the initial snapshot rather than waiting on the target. It also ignores self-references targeting `physical_field(resource.kind)` so a resource referencing its own generated name creates no self-loop.

Build-time export analysis can add module links after declaration completes. `relink()` restores `depends_on` from `fixed_dependencies` when present, re-runs `arrange()`, and recomputes `add_dependencies()` so the distinction between fixed edges and removable contributions stays intact for the [cycle planner](./planner.md).

## Graph handoff and cycles

Three CLI modules consume the finalized manifest without mutating the source declarations:

- `public_graph()` in `blood/packages/cli/graph.blood` strips state token sources and function bodies, computes `state_target` via `snapshot(wanted, [], false)`, and writes the initial `Graph` line emitted by `serve_graph()`.
- `provider_graph()` in `blood/packages/cli/config.blood` strips collected `parts` back to `inputs.base`, extracts named `dependencies`, and removes derived provider fields so installed TypeScript provider classes receive the original config.
- `deploy_units()` in `blood/packages/cli/cycles.blood` runs iterative Tarjan's algorithm via `components()` to collapse strongly connected components. Inside a cycle, `first_edges()` keeps only edges outside the cycle or listed in `fixed_dependencies` when selecting placeholder resources.

## Inspecting a graph

Run `notation graph` in an app directory with the target toolchains installed to inspect the initial metadata line:

```sh [Terminal]
notation graph </dev/null > graph.json
node -e 'const g=require("./graph.json"); console.log(g.resources.find(r=>r.id==="aws:lambda:checkout"))'
```

The first line omits parameter values. Send a JSON request on `stdin` as documented in [notation graph](../cli/graph.md) to evaluate concrete parameters for a resource.
