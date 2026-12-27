# Module Analysis

Notation Deploy analyzes Blood handlers at compile time using compiler-supplied metadata rather than parsing source text with an external AST tool. Derivers in `blood/packages/notation/` read a function's `std.meta.Schema`, validate its signature and service requirements, and emit both a declaration helper and an invocation adapter.

## Deriver pipeline

Every handler derive delegates its signature walk and code generation to `derive_function()` and `function_items()` in `blood/packages/notation/function.blood`:

```mermaid [handler derive pipeline]
flowchart TD
  FN["Handler fn with derive attr"] --> SCHEMA["std.meta.Schema"]
  SCHEMA --> DRV["Provider deriver (lambda, worker, object, rpc, tail)"]
  DRV --> CORE["notation.function_items()"]
  CORE --> DECL["fn.node and fn.node_with"]
  CORE --> HANDLE["fn.handle(request) returning Reply"]
  CORE --> RPC_CALL["fn.call(...) for Rpc"]
  DECL --> SIG["notation.Signature"]
  SIG --> MAN["Manifest.functions"]
```

Provider derivers configure `FunctionNode` descriptors that determine the generated method names, target resource type, options type, and allowed built-in services:

| Deriver | Generated methods |
| :--- | :--- |
| `notation.aws.Lambda` | `lambda`, `lambda_with`, `handle` |
| `notation.cloudflare.Worker` | `worker`, `handle` |
| `notation.cloudflare.Object` | `object`, `handle` |
| `notation.cloudflare.Rpc` | `rpc`, `rpc_with`, `call`, `handle` |
| `notation.cloudflare.Tail` | `tail`, `handle` |

When `FunctionNode.default_options` is set (`Lambda` and `Rpc`), `function_items()` generates both `<fn>.<node>` using defaults and `<fn>.<node>_with(options)`. When `default_options` is absent (`Worker`, `Object`), `<fn>.<node>` requires options directly. `Tail` takes no options and verifies a single `std.Vec` parameter returning unit.

## Signature inspection and service checks

`function_items()` rejects any target whose `def_info(s, s.target).shape` is not `.Fn`. It then walks `sig.needs` and resolves each required service to its full path. Paths beginning with `std.`, `notation.`, `aws.`, or `cloudflare.` are rejected unless present in `node.services`:

- **`notation.aws.Lambda`** – Allows `notation.aws.Env`.
- **`notation.cloudflare.Worker` and `notation.cloudflare.Tail`** – Allow `notation.cloudflare.Env`.
- **`notation.cloudflare.Object` and `notation.cloudflare.Rpc`** – Allow `notation.cloudflare.Env` and `notation.cloudflare.Storage`.

Two naming helpers map compiler paths to graph identifiers:

- **`outer_service(path)`** – Stops at the first segment starting with an uppercase ASCII letter, so `shop.ViewCounts.Read` maps to `shop.ViewCounts`, which owns the declared resource offer.
- **`function_id(path)`** – Drops namespaces up through the last `runtime` segment (or the app namespace when no `runtime` segment exists) and joins the rest in kebab case, turning `shop.runtime.views.count` into `views-count`.

## Parameter classification

`function_items()` inspects each parameter's type and attributes (`notation.ParamAttrs`) to wire the decoder call inside `<fn>.handle`:

| Parameter shape | Wire source |
| :--- | :--- |
| Scalar or optional scalar | Path or query parameter decoded via `notation.read_param` |
| Header or cookie attribute | Named request header or cookie decoded via `notation.read_param` |
| Struct or enum | JSON body decoded via `notation.read_body` |
| Body attribute | Forced JSON body decoding via `notation.read_body` |
| Text or bytes attribute | Raw body via `notation.Request.text` or `notation.Request.bytes` |
| Raw request parameter | Whole `notation.Request` passed directly without decoding |
| Claims trait implementation | Token claims decoded via `node.claims` reader |
| RPC positional argument | Indexed JSON element decoded via `notation.cloudflare.read_argument` |

Each parameter accepts at most one wire attribute (`header`, `cookie`, `body`, `text`, or `bytes`), and `header`/`cookie` require a scalar or optional scalar type. A function accepts at most one body parameter, at most one `notation.Request`, and at most one claims parameter. Optional bodies are rejected, and `Rpc` methods cannot return `notation.Response`.

The core descriptor that connects provider derivers to `function_items()` is `FunctionNode`:

```blood [blood/packages/notation/function.blood]
pub struct FunctionNode {
    pub name: str
    pub declare: str
    pub handle: str
    pub typed_handle: bool = true
    pub services: Vec<str> = []
    pub provider: str
    pub options: str
    pub argument_reader: Option<str> = .None
    pub default_options: Option<str> = .None
    pub claims: Option<str> = .None
}
```

## Dual-phase verification

The emitted metadata feeds two distinct phases using the same signature:

1. **Declaration phase** – Generated `<fn>.<node>` calls pass `notation.signature(...)` to the provider's `declare` helper, which registers a `notation.Function` inside `Manifest.functions` (see [Resource Graph](./resource-graph.md)). When `Infra.Program` closes, `connect()` in `infra.blood` checks every entry in `function.needs` against `Infra.offer` records using `outer_service()`. On `BuildMode` other than `.Reuse`, `FrontEnd.Blood.manifest()` calls `notation.host.check_functions()`, which runs `blood check` against every `<fn>.handle` and every required `<service>.Sim` layer because infra evaluation alone does not typecheck unused handlers.
2. **Invocation phase** – The generated `<fn>.handle(request)` decodes every argument, invokes the user function, encodes the return value with `replied`, `replied_nothing`, or `responded`, and catches declared errors plus `notation.BadRequest`.

For `DurableObject` handlers, `connect()` matches offers against kind `"Worker"` because the hosting Worker and its objects share one set of bindings.

## External JavaScript and TypeScript modules

The Blood CLI does not parse JavaScript or TypeScript syntax. When an external module requires export analysis, Blood delegates to `node_modules/.bin/notation graph --files`:

- **Durable Object hosting** – `external_exports()` in `namespaces.blood` sends `{ inspect: true }` for each external Worker bundle or file that binds a namespace and reads `exports.names`. `hosts()` verifies that exactly one binding Worker exports each namespace's `class_name`.
- **Lambda export checks** – `build_inputs()` in `files.blood` records `{ names, stars }` returned alongside bundle and archive builds. When `stars` is empty and `names` is non-empty, the CLI rejects a `LambdaFunction` whose `Handler` export is missing before deployment. An unresolved star re-export disables that check.

For declarations authored in TypeScript, the [TypeScript module analyser](../../../docs/internals/module-analysis.md) still handles AST inspection behind the graph subprocess boundary.
