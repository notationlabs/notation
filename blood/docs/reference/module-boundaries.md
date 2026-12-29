# Module Boundaries Reference

Notation Deploy compiles a Blood package into a declaration executable and separate runtime executables for Lambda functions, Cloudflare Workers, and local simulations. Namespaces, visibility, the `notation.Infra` service, and function derivers define what runs at deploy time versus inside each deployed target.

## Program kinds

Each target starts from a distinct generated or declared entry point:

| Program | Entry point |
| :--- | :--- |
| Declaration | Entry function named in `package.blood` |
| Lambda | Generated `bootstrap` binary for `aarch64-unknown-linux-gnu` |
| Worker | Generated JavaScript module plus compiled WebAssembly |
| Durable Object | Class exported by its hosting Worker module |
| Simulation | Generated local handler package |

Declaration builds write `.notation/build/infra.bin` for `compile`, `graph`, and live `plan`, `deploy`, or `watch`, and `.notation/inspect.bin` for preview runs. A `--no-compile` run reuses the last `.notation/build/infra.bin` without rebuilding. Lambda builds write per-function sources and a `linux-cc` Zig linker wrapper under `.notation/build/` when cross-compiling from macOS. Worker builds emit `<owner>.wasm` and `<owner>.modules.json` alongside a JavaScript wrapper hosting `WorkerEntrypoint` and any `DurableObject` subclasses.

## Namespace and visibility contract

Directories such as `infra`, `runtime`, and `shared` organize source files for readers. The Blood compiler enforces boundaries through namespaces, `pub` visibility, and service `needs` rows:

| Boundary | Rule |
| :--- | :--- |
| Shared types | Define `std.Json` payloads and shared `service` traits in a neutral namespace |
| Generated entry points | Mark handler functions `pub` so generated packages can call them |
| Cross-namespace calls | Mark infra helpers and declarations `pub` when referenced outside their file |
| Service implementations | Keep cloud calls inside provider layers rather than declaration code |

Because the declaration executable runs during `plan` as well as `deploy`, calling cloud APIs directly from declaration code bypasses planning, state tracking, and locks. Payloads crossing queues, HTTP routes, or Worker RPC boundaries must serialize via `std.Json`; in-process handles cannot travel in those payloads.

External TypeScript files passed to `notation.bundle` follow the TypeScript compiler's [module rules](../../../docs/reference/module-boundaries.md).

## Infra service boundary

Infrastructure code receives `notation.Infra` from a provider layer alongside `notation.Infra.Program(app)`:

```blood [blood/packages/notation/infra.blood]
pub service Infra {
    fn app() -> str
    fn stage() -> str
    fn declare(move resource: Resource)
    fn declared(id: str) -> bool
    fn check(id: str, param: str, validate: fn(str) -> str)
    fn mapping(input: std.json.Value) -> (u64, Option<std.json.Value>)
    fn answer(move result: CheckResult)
    fn contribute(id: str, param: str, value: std.json.Value)
    fn append(id: str, param: str, value: std.json.Value, placement: Placement)
    fn add_function(move function: Function)
    fn add_namespace(move options: notation.cloudflare.DurableObjectOptions)
    fn offer(move offer: Offer)
    fn function(resource: str) -> Option<Function>
    fn refuse(move problem: str)
}
```

Application infrastructure code typically calls only `app()` and `stage()`. The remaining operations register resources, deferred checks, `map` callbacks, contributions, functions, Durable Object namespaces, service offers, and validation errors from provider packages.

## Function derivation rules

`notation.derive_function` and `notation.function_items` generate `<fn>.handle` and `<fn>.<node>` for each derived handler. When `FunctionNode.default_options` is set, the deriver emits `<fn>.<node>` with defaults and `<fn>.<node>_with` accepting explicit options.

### Reserved service namespaces

A handler cannot request services under `std.`, `notation.`, `aws.`, or `cloudflare.` unless the target's `FunctionNode.services` list permits them:

| Deriver | Allowed built-in services |
| :--- | :--- |
| `notation.aws.Lambda` | `notation.aws.Env` |
| `notation.cloudflare.Worker` | `notation.cloudflare.Env` |
| `notation.cloudflare.Object` | `notation.cloudflare.Env`, `notation.cloudflare.Storage` |
| `notation.cloudflare.Rpc` | `notation.cloudflare.Env`, `notation.cloudflare.Storage` |
| `notation.cloudflare.Tail` | `notation.cloudflare.Env` |

Custom application services declared in your package namespace are allowed in `needs` and matched against `Infra.offer` registrations during graph finalization.

### Function ID derivation

Unless options override `id`, `function_id(path)` builds the default ID from the function's qualified path:

- **With `runtime` segment** – Drops every namespace up to and including the last `runtime` segment.
- **Without `runtime` segment** – Drops only the package's outermost namespace segment.
- **Case conversion** – Converts remaining segments to lowercase kebab-case and joins them with `-`.

For example, `shop.runtime.views.count` becomes `views-count`.

### Service offer matching

`connect` runs when `Infra.Program` closes, so functions and resources can be declared in any order:

- **Outer service lookup** – `outer_service(path)` keeps segments through the first capitalized segment, so `shop.ViewCounts.Read` matches an offer for `shop.ViewCounts`.
- **Target kind mapping** – Durable Object handlers match offers registered for `"Worker"` because a Worker and the Durable Objects it hosts share one set of bindings.
- **Deduplication** – Each `(function.resource, service)` pair receives an offer's contributions once.
- **Error reporting** – Missing offers or offers restricted to a different target kind record a refusal and prevent manifest emission.

## Manifest contract

The declaration program writes a JSON `notation.Manifest` to stdout, or prints validation errors to stderr:

```blood [blood/packages/notation/manifest.blood]
@derive(std.Json)
pub struct Manifest {
    pub app: str
    pub stage: str
    pub stateless: bool = false
    pub typescript_cli: str = "node_modules/.bin/notation"
    pub state: Option<SharedState> = .None
    pub resources: Vec<Resource>
    pub functions: Vec<Function> = []
    @std.Json(omit_empty)
    pub namespaces: Map<str, notation.cloudflare.DurableObjectOptions> = Map.new()
}

@derive(std.Json, Eq)
pub struct Function {
    pub id: str
    pub path: str
    pub needs: Vec<str>
    pub params: Vec<str> = []
    pub raw_request: bool = false
    pub body: Option<str> = .None
    @std.Json(omit_empty)
    pub claims: Option<str> = .None
    pub kind: str
    pub resource: str
    @std.Json(omit_empty)
    pub method: Option<Method> = .None
}

@derive(std.Json, Eq)
pub struct Method {
    pub owner: str
    pub name: str
}
```

`Function.owner()` returns `method.owner` for named Worker or Durable Object methods and `function.id` otherwise. `Function.kind` is `"Lambda"`, `"Worker"`, or `"DurableObject"`.

## Durable Object host rules

When resolving Durable Object namespaces across Workers, the CLI enforces five rules:

| Rule | Requirement |
| :--- | :--- |
| Export check | External code bundles are inspected with `graph --files` for class exports |
| Single host | At most one Worker binding a namespace may export its class |
| Required host | At least one Worker binding a namespace must export its class |
| Unique class | One Worker cannot host two namespaces with the same `class_name` |
| Blood handler placement | A Blood Durable Object handler must be bound on the Worker that hosts it |

For Workers built from Blood functions, exported class names come directly from `DurableObject` entries in `Manifest.functions` whose `resource` matches the Worker script ID. When a namespace has a container, `add_container` attaches `ContainerImage` and `ContainerApplication` resources to the hosting Worker's group.

## Compile checks

Running `notation compile` builds the declaration executable and every Lambda and Worker artifact without calling cloud APIs:

| Check | Scope |
| :--- | :--- |
| Function derivers | Enforces allowed `needs`, parameter attributes, and return types |
| Graph validation | Rejects duplicate IDs, missing offers, and invalid refs or state uses |
| Durable Object hosting | Verifies class exports, single ownership, and binding placement |
| Artifact builds | Compiles declaration, Lambda `bootstrap`, and Worker Wasm/JS outputs |
| Generated files | Writes outputs for file-generating resources in the manifest |

See [Compile](../cli/compile.md) for CLI invocation details. An in-process test supplying mock service layers verifies only that test's wiring, not the deployed target's offers.
