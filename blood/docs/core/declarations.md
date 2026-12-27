# Declarations

In Notation Deploy, infrastructure code runs locally to register resources into a deployment graph. Calling a declaration function such as `Orders.queue()` or `runtime.checkout.lambda()` records a resource and returns a typed handle without running handler code or touching cloud APIs.

## Colocated compute

Annotate functions in `runtime/` with `@derive(notation.aws.Lambda)` or `@derive(notation.cloudflare.Worker)` to generate declaration helpers alongside each handler's runtime entry point.

### AWS Lambda

`@derive(notation.aws.Lambda)` generates `lambda()`, `lambda_with(options)`, and `handle(request)` for the function. Mount the returned handle onto an API Gateway route or queue subscription in `infra/`:

::code-group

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

```blood [infra/shop.blood]
namespace shop

pub fn infra() needs { notation.aws.Infra } {
    let orders = Orders.queue_with(visibility_timeout: .Some(60))
    let api = notation.aws.api(id: "shop")
    api.get("/prices/{item}", runtime.price.lambda())
    api.post("/orders", runtime.checkout.lambda_with(timeout: .Some(10), memory: .Some(256)))
}
```

::

Pass the returned `Function<E>` handle directly to `api.post` or `queue.subscribe`. The compiler checks that queue consumers accept the queue's message type.

### Cloudflare Worker

`@derive(notation.cloudflare.Worker)` generates `worker(options)` for declaring a Worker with explicit `notation.cloudflare.WorkerOptions`:

```blood [infra/views.blood]
namespace shop

pub fn infra() needs { notation.cloudflare.Infra } {
    let options = notation.cloudflare.WorkerOptions {
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
    }
    runtime.views.record.worker(options)
    runtime.views.count.worker(options)
    ViewCounts.kv()
}
```

When you omit `id` from `LambdaOptions` or `WorkerOptions`, Deploy derives the ID from the handler's namespace and name. Setting `id: .Some("custom-name")` overrides it.

## Reusable declarations

Write normal generic Blood functions in `infra/` to bundle recurring resource patterns. This helper attaches a dead-letter queue and subscribes a consumer to any queue:

```blood [infra/consume.blood]
namespace shop

pub fn consume<T>(
    queue: notation.aws.QueueNode<T>,
    handler: notation.aws.Function<T>,
) needs { notation.aws.Infra } {
    let failed = notation.aws.queue<T>(
        id: "${queue.id}-failed",
        fifo: queue.fifo,
    )
    queue.dead_letters(failed, after: 3)
    queue.subscribe(handler)
}
```

The type parameter `T` guarantees that the source queue, dead-letter queue, and handler share the same message type. Calling `consume` twice with the same source queue declares `${queue.id}-failed` twice, which Deploy rejects when finalizing the graph.

## Graph wiring

Each declaration registers resources and records the services required by any function it creates:

| Declaration | Description |
| :--- | :--- |
| Derived Lambda | Declares the Lambda function, IAM role, role policy, log group, and zip archive |
| Derived Worker | Declares the Worker script, generated module bundle, and optional `workers.dev` subdomain |
| Queue or KV service | Declares the underlying cloud resource and offers environment or binding contributions |
| Trigger wiring | Attaches routes, subscriptions, or permissions pointing at a declared function handle |

When a handler lists `needs { shop.Orders }`, Deploy matches that service against the offer registered by `Orders.queue()` at the end of graph collection. Because matching runs last, infrastructure code can declare resources and functions in any order.

## Prebuilt bundles

Use `notation.aws.lambda` or `notation.cloudflare.worker` in `infra/` when deploying JavaScript, TypeScript, zip archives, or externally built handlers:

::code-group

```blood [infra/external-lambda.blood (AWS)]
let legacy_bundle = notation.bundle(
    id: "legacy-orders",
    platform: .Node,
    entry: "external/legacy-orders.ts",
)

let legacy = notation.aws.lambda(
    id: "legacy-orders",
    code: .Bundle(legacy_bundle),
    timeout: .Some(15),
)
```

```blood [infra/external-worker.blood (Cloudflare)]
let webhooks_bundle = notation.bundle(
    id: "webhooks-bundle",
    platform: .Workerd,
    entry: "external/webhooks.ts",
)

let webhooks = notation.cloudflare.worker(
    "webhooks",
    .Bundle(webhooks_bundle),
    notation.cloudflare.WorkerOptions {
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
    },
)
```

::

`notation.aws.lambda` also accepts `.File(path)` and `.Zip(path)`. `notation.cloudflare.worker` also accepts `.File(path)` and `.Entrypoint` for Blood RPC Workers without a fetch handler.

Use `add_env` and `add_policy` on AWS `Function` handles, or `add_bindings` on Cloudflare `Endpoint` handles, to contribute extra configuration after declaration.

## Conditional declarations

Use standard Blood `if` statements and `for` loops to vary declarations by stage or configuration. Keep resource IDs stable across runs. If a branch stops declaring a resource that exists in state, the next live deploy plans its deletion (see [Reconciliation](./reconciliation.md)).

## Passing outputs into declarations

Deploy-time outputs such as `orders.url()`, `orders.arn()`, or `worker.url()` are represented as `notation.Output` references rather than raw strings. Pass them into options like `env` or `bindings`, or transform them with `notation.all` and `.map` as shown in [Outputs and contributions](./outputs-and-contributions.md).
