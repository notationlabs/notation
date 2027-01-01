# Introduction

Notation Deploy is a framework for defining and deploying cloud infrastructure and serverless functions in one Blood codebase. Types, service contracts, environment variables, and bindings flow from your declarations straight into your handler code.

- :yes Deploys functions and the resources they use from one Blood codebase
- :yes Checks handler inputs, queue messages, and service dependencies with the Blood compiler
- :yes Shows what a deploy will change, with `notation plan --live`
- :yes Continues an interrupted deploy when you run it again

::facts

- Package: `notation`
- Language: Blood 0.0.23
- Deploys to: [AWS](../providers/aws/overview.md), [Cloudflare](../providers/cloudflare/overview.md)
- State: SQLite or a shared Cloudflare store
- Licence: Apache-2.0
- Source: [GitHub](https://github.com/notationlabs/notation)

::

## Application structure

A Deploy project separates files into **runtime** modules for colocated compute handlers, **infra** modules for supporting cloud resources, and **shared** modules for schemas, errors, and service interfaces.

### Example: AWS API Gateway and SQS

With `notation.aws.Lambda` and `notation.aws.Queue`, you define message types and queue operations in `shared/`, declare a handler with `needs` and `fails` in `runtime/`, and wire routes in `infra/`.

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
    api.post("/orders", runtime.checkout.lambda())
}
```

```blood [shared/schema.blood]
namespace shop

@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}

@derive(std.Json)
pub struct Receipt {
    pub item: str
    pub status: str
}
```

```blood [shared/services.blood]
namespace shop

@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

```blood [main.blood]
namespace shop

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let store = notation.SharedState {
        name: "shop-state",
        token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
    }
    let app = notation.App {
        name: "shop",
        default_stage: "dev",
        state: .Some(store),
    }
    provide { notation.aws.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

::

The same `needs { shop.Orders }` tells the Blood compiler what layer to supply and tells Deploy which queue URL and IAM permission the Lambda function receives. During local simulation, `Orders.Sim` replaces the queue with an in-memory implementation.

### Example: Cloudflare Worker

With `notation.cloudflare.Worker` and `notation.cloudflare.Kv`, handlers declare KV access as a Blood service and Deploy attaches the binding automatically.

::code-group

```blood [runtime/views.blood]
namespace shop.runtime.views

@derive(notation.cloudflare.Worker)
pub fn record(visit: shop.Visit) -> u64 needs { shop.ViewCounts } {
    let total = (shop.ViewCounts.get(visit.page) ?? 0) + 1
    shop.ViewCounts.put(visit.page, total)
    total
}

@derive(notation.cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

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

```blood [shared/services.blood]
namespace shop

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

::

`ViewCounts.Read` restricts `count` to reading keys at compile time while sharing the same `view-counts` KV namespace declared by `ViewCounts.kv()`.

## Separate declaration and runtime builds

Deploy builds your declaration program separately from each function bundle so deployment code never ships inside Lambda binaries or Workers:

- **Declaration program** – Runs `main` locally to collect resources, routes, and service offers into a deployment manifest.
- **Runtime builds** – Compiles each handler into a standalone Lambda `bootstrap` executable or Cloudflare Worker WebAssembly bundle wired to live service layers.

## Safe deployments

On the first live deploy, Deploy can create a [managed state store](./state.md) on Cloudflare before deploying the app to AWS, or record state in local SQLite. Teammates and CI read the same store to update the same deployment.

Running `notation plan --live` compares your declarations with stored records and live provider resources. Running `notation deploy --live` locks the stage while applying changes in dependency order.

If a network failure or crash interrupts a run, run the same command again. Deploy skips finished resources and takes over an interrupted create when it can identify the resource (see [Recovery](./recovery.md)).

## Supported providers

The package `notation` includes AWS and Cloudflare resource declarations alongside credential integrations through the companion provider packages:

::table{open stack}

| Provider | Used for |
| :--- | :--- |
| :logo{name=aws} [AWS](../providers/aws/overview.md) | Lambda, API Gateway, SQS, and EventBridge |
| :logo{name=cloudflare} [Cloudflare](../providers/cloudflare/overview.md) | Workers, Durable Objects, Containers, Workflows, Queues, D1, KV, R2, Vectorize, Artifacts, DNS, Tunnels, Lists, AI Gateway, Access, and Secrets |
| :logo{src="../../../docs/logos/infisical.svg"} [Infisical](../providers/infisical/sources.md) | Secrets |
| :logo{src="../../../docs/logos/1password.svg"} [1Password](../providers/1password/sources.md) | Secrets |

::

`notation` also supports file and zip artifacts, environment variables, and `.env` state tokens.
