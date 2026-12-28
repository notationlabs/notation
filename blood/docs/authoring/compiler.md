# Handler Derives

Notation Deploy in Blood uses compile-time `@derive` traits instead of TypeScript's JSDoc `@declaration` and `@resource` marks. A derive inspects a Blood function, service, or struct through `std.meta.Schema` and generates both the infrastructure declaration helper and the runtime adapter that decodes inputs, provides services, and encodes replies or errors.

## Connect a handler to a service

An order-processing flow splits into three pieces: a service declaring the queue contract, a handler function naming the service in its `needs` row, and infrastructure code binding the two together.

::code-group

```blood [shared/services.blood]
@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

```blood [runtime/checkout.blood]
namespace shop.runtime

@derive(notation.aws.Lambda)
pub fn checkout(
    order: shop.Order,
) -> shop.Receipt needs { shop.Orders } fails { shop.SoldOut } {
    if order.item == "cake" {
        fail shop.SoldOut { item: order.item.clone() }
    }
    shop.Orders.send(order)
    shop.Receipt { item: order.item.clone(), status: "accepted" }
}
```

```blood [infra/orders.blood]
let orders = shop.Orders.queue_with(visibility_timeout: .Some(60))
orders.subscribe(runtime.ship.lambda_with(timeout: .Some(30), memory: .Some(256)))

let api = notation.aws.api(id: "shop")
api.post("/orders", runtime.checkout.lambda())
```

::

Each derive generates the glue for its side of the boundary:

- **`@derive(notation.aws.Queue)`** – Generates `Orders.queue`, `Orders.queue_with`, `Orders.Sim`, and `Orders.Live`. Declaring the queue calls `notation.Infra.offer` so any Lambda needing `shop.Orders` automatically receives the queue URL environment variable and `sqs:SendMessage` IAM statement.
- **`@derive(notation.aws.Lambda)`** – Generates `checkout.lambda`, `checkout.lambda_with`, and `checkout.handle`. Infrastructure code wires the Lambda without reading ARNs or writing IAM policies by hand.

Test both the accepted and rejected paths locally with [`sim`](../cli/sim.md) before deploying:

```sh [Terminal]
sim POST /orders '{"id":"1","item":"tea"}'
sim POST /orders '{"id":"2","item":"cake"}'
```

The simulator provides `shop.Orders.Sim` in process, so only the accepted order records a queue send effect.

## Split infra and runtime

In TypeScript, `@notation/build` reads JSDoc marks and relies on a `"notation-runtime"` export condition to strip deployment code from bundles. In Blood, `@deriver` traits and `notation.derive_function` separate the two sides at compile time.

| Concept | Blood mechanism |
| :--- | :--- |
| Declaration mark | `@deriver` trait emitting `<fn>.<node>` |
| Runtime entry | Generated `<fn>.handle` keeping the handler's `needs` row |
| Environment access | `notation.aws.Env` or `notation.cloudflare.Env` service layers |
| Target build | Generated `main` or Wasm entry points from `notation compile` |

Built-in providers supply derives for compute, messaging, storage, and auth. See [Derive Attributes](../reference/compiler-marks.md) for the full list of AWS and Cloudflare attributes.

## Author a custom function derive

Library authors can define custom compute derives by calling `notation.derive_function` with a `notation.FunctionNode`. The built-in Lambda, Worker, Durable Object, RPC, and tail derives all build on `notation.derive_function` or `notation.function_items`.

| Field | Role |
| :--- | :--- |
| `name` | Generated declaration method suffix |
| `declare` | Path to the function registering graph resources |
| `handle` | Return type path of the generated declaration function |
| `typed_handle` | Whether `handle` takes the inferred event type argument |
| `services` | Reserved-prefix services this handler may request directly |
| `provider` | Provider service path required in the declaration `needs` row |
| `options` | Options struct path, or empty when taking no options |
| `default_options` | Optional zero-arg default constructor enabling `<fn>.<name>_with` |
| `argument_reader` | Optional positional JSON decoder for RPC methods |
| `claims` | Optional token claims reader path |

Define the trait with `@deriver`, list every symbol referenced by the generated code in `uses`, and call `notation.derive_function` from the deriver function.

```blood [src/job.blood]
namespace acme

@deriver(
    derive_job,
    attrs: notation.ParamAttrs,
    outputs: ["fn {T}.job", "fn {T}.job_with", "fn {T}.handle"],
    uses: [
        notation.Infra,
        notation.Reply,
        notation.Request,
        notation.Request.text,
        notation.Request.bytes,
        notation.Response,
        notation.responded,
        notation.BadRequest,
        notation.read_param,
        notation.read_body,
        notation.replied,
        notation.replied_nothing,
        notation.failed,
        notation.signature,
        std.Option,
        notation.aws.Function,
        notation.aws.Provider,
        notation.aws.LambdaOptions,
        notation.aws.LambdaOptions.default,
        declare_job,
    ],
)
pub trait Job {}

pub fn derive_job(s: std.meta.Schema) -> std.meta.DerivePlan {
    try {
        notation.derive_function(s, .{
            name: "job",
            declare: "acme.declare_job",
            handle: "notation.aws.Function",
            provider: "notation.aws.Provider",
            options: "notation.aws.LambdaOptions",
            default_options: .Some("notation.aws.LambdaOptions.default"),
            services: ["notation.aws.Env"],
        })?
    } catch {
        std.meta.Refused { field, reason } => .Refuse { field, reason },
    }
}

pub fn declare_job<E>(
    default_id: str,
    signature: notation.Signature,
    options: notation.aws.LambdaOptions,
) -> notation.aws.Function<E> needs { notation.aws.Infra } {
    notation.aws.declare_lambda<E, ()>(default_id, signature, options)
}
```

Keep three constraints in mind when writing a deriver on top of `notation.derive_function`:

- **Include every emitted symbol in `uses`** – Blood resolves symbols referenced inside generated expressions only if they appear in the `@deriver` trait's `uses` list.
- **Respect reserved service prefixes** – Services starting with `std.`, `notation.`, `aws.`, or `cloudflare.` are refused in handler `needs` rows unless explicitly listed in `node.services`.
- **Expect derived default IDs** – `notation.derive_function` derives `default_id` by taking segments after the last `runtime` namespace (or after the app's own namespace) and converting them to kebab-case, turning `shop.runtime.views.count` into `"views-count"`.

## Parameter decoding and error mapping

`notation.function_items` generates `<fn>.handle(request: notation.Request) -> notation.Reply` by inspecting each parameter and return type:

- **Scalar parameters** – `str`, numeric scalars, `bool`, and `Option` of those decode through `notation.read_param`, reading `header`, `cookie`, path, or query in that order.
- **Body parameters** – Any other type decodes through `notation.read_body` (or `Request.text` / `Request.bytes` with parameter attributes). A handler accepts at most one body parameter, and optional bodies are refused.
- **Raw request** – A single `notation.Request` parameter passes through unchanged and cannot carry parameter attributes.
- **Claims parameters** – When `node.claims` is set, a parameter whose type implements the derived trait decodes through that reader. That is why `@derive(notation.aws.Claims)` emits `impl notation.aws.Lambda for {T}` alongside `impl notation.aws.Claims for {T}`.
- **Positional RPC arguments** – When `node.argument_reader` is set, every parameter decodes positionally from `request.event.args`, and returning `notation.Response` is refused.
- **Return encoding** – `notation.Response` calls `notation.responded`, `()` calls `notation.replied_nothing`, and any `std.Json` value calls `notation.replied`.

Errors declared in `fails { ... }` – plus `notation.BadRequest` when the handler accepts decoded inputs – are caught by `notation.catch_errors` and formatted through `notation.failed`. Derive `std.Json` and `notation.Error` with `@notation.Error(status: 409)` on public error types (valid statuses are 400 to 599; status 0 keeps details private and returns 500). `notation.BadRequest` returns 400 for unreadable parameters or bodies and 403 for invalid claims.

## How generated target programs run

When you run [`notation compile`](../cli/compile.md) or deploy live, Deploy generates target packages under `.notation/` that wire each handler's `<fn>.handle` to live service layers:

```mermaid [Target program generation]
flowchart TD
    A["Handler with <fn>.handle"] --> B{"Function kind"}
    B -->|"Lambda"| C["aarch64-unknown-linux-gnu bootstrap"]
    B -->|"Worker / Durable Object"| D["wasm32-unknown-unknown cdylib + index.mjs"]
    C --> E["aws.Events.Lambda + Env.Live + service.Live"]
    D --> F["JSPI host wrapper + Env + Storage"]
```

- **AWS Lambda** – Generates a `main` loop under `.notation/lambda`, cross-compiles to `aarch64-unknown-linux-gnu` as `bootstrap` (using a Zig linker shim on macOS), and provides `notation.aws.Events.Lambda`, `notation.Lock.Unused` and `notation.aws.Client.Curl(notation.aws.settings())` when any service other than `notation.aws.Env` is needed, `notation.aws.Env.Live` restricted to valid declared variable names, and `<service>.Live` for each remaining service in `function.needs`.
- **Cloudflare Workers and Durable Objects** – Generates a `cdylib` package under `.notation/worker`, compiles to `wasm32-unknown-unknown`, exports one `call_<n>` symbol per fetch, RPC, or tail handler, and packages `handler.wasm` with a JavaScript host module into `.modules.json`. The host uses WebAssembly JSPI (`Suspending` / `promising`) to pause and resume Blood calls across async binding and Durable Object storage operations, and enforces a 1 MB incoming request body limit.
