# TypeScript

This page lists what each part of the Blood version replaces.

## API

| TypeScript | Blood |
|---|---|
| `create-notation my-app` | [`create-notation my-app --blood`](/docs/start) |
| `queue({ id, schema: Order })` | A service with `@derive(aws.Queue)` and `@aws.Queue(id: ..)`, declared with `Orders.queue()`. Without a service, `aws.queue<Order>(id: ..)` |
| `infra/consumed.ts`, a function that declares resources | `infra/consume.blood`, the same |
| `deadLetterQueue: { queue: failed, maxReceiveCount: 3 }` | `orders.dead_letters(failed, after: 3)` |
| `api({ id })` | `aws.api(id: ..)` |
| `router(api).post("/orders", () => checkout)` | `api.post("/orders", runtime.checkout.lambda(..))` |
| `eventSourceMapping({ source: orders, target: () => ship })` | `orders.subscribe(runtime.ship.lambda(..))` |
| `new kv.KVNamespace(id, { config: { Title } })` | A service with `@derive(cloudflare.Kv)` and `@cloudflare.Kv(id: ..)`, declared with `ViewCounts.kv()` and titled `<app>--<stage>--<id>` |
| `kvJson({ id, namespace, key, schema })` | [`namespace.document<Display>(id: .., key: ..)`](/docs/stores) and `document.contribute(fields)` |
| `readKVJson(env.SETTINGS, key, schema)` | `cloudflare.read_kv_json<Display>("SETTINGS", key)?` |
| `event.pathParameters?.item` | A parameter, `item: str` |
| `event.queryStringParameters?.quantity` | A parameter, `quantity: Option<u64>` |
| `event.headers["x-tenant"]` | A parameter with `@aws.Lambda(header: "X-Tenant")` |
| `checkout.decode(event)`, for the body | A parameter that is a struct, `order: shop.Order` |
| `$lambda({ id, event })` and `handler` | A function with `@derive(aws.Lambda)`. Its ID is its name, or the option `id` of `lambda_with` |
| `env` and `policy` in `$lambda` | The `needs` row of the function |
| `event.cookies`, `event.rawPath`, `event.body` | A `notation.Request` or individual [parameters](/docs/apis) |
| `return { statusCode: 201, headers, cookies, body }` | Return a `notation.Response` |
| `return { statusCode: 409, body }` | `fail shop.SoldOut { item }`, with the status on the error |
| `return { batchItemFailures }` | `fail`, in a function that a queue calls |
| `reportBatchItemFailures: true` | Always on |
| `lambda({ id, code, handler, runtime })` | `aws.lambda(id: .., code: .File(..), handler: .., runtime: ..)`, or `.Zip(..)` for an archive |
| `bundle({ id, entry, platform })` | `notation.bundle(id: .., entry: .., platform: .Node)` for Lambda or `.Workerd` for a Worker |
| `timeout`, `memory` and `concurrency` in `$lambda` | The options of `lambda_with` |
| `env` and `fn.env()` | `env: [("TITLE", .Text("Shop"))]` and `aws.Env.get("TITLE")?` |
| `policy` and `queue.grant(...)` | `policy: [orders.grant([.SendMessage])]`, or `fn.add_policy(...)` |
| `eventBus({ id })` and `eventBridge.schema(detail)` | A service with `@derive(aws.EventBus)` and `@aws.EventBus(id: ..)`, declared with `OrderEvents.event_bus()` |
| `rule({ pattern, target })` | `events.order_placed.matching(..).subscribe(..)` |
| `schedule(..)` | `aws.rate(1, .Day).subscribe(..)`, `aws.cron(..)` and `aws.once(..)` |
| `jwtAuthorizer({ issuer, audience })` and `authSchema(claims)` | `api.jwt_authorizer<Customer>(..)`, and a struct with `@derive(aws.Claims)` |
| `$worker({ id })` and the default export | A function with `@derive(cloudflare.Worker)` |
| Methods on a `WorkerEntrypoint` or `DurableObject` | [`@derive(cloudflare.Rpc)` and `methods`](/docs/functions), with JSON arguments and results |
| `tail(events)` | [`@derive(cloudflare.Tail)` and `.tail()`](/docs/functions) |
| `worker({ id, code })` | `cloudflare.worker("api", .File("api.mjs"), ..)` or `.Bundle(code)` |
| `addBindings(api, { FRONT: front })` | `api.add_bindings([("FRONT", .Service("front"))])` |
| `new r2.R2Bucket(id, ..)` | `cloudflare.r2_bucket(id: .., name: ..)` |
| R2 CORS, locks, tags and local uploads | `bucket.cors(...)`, `bucket.locks(...)`, `bucket.tags(...)` and `bucket.local_uploads(...)` |
| `new r2.R2Catalog(id, ..)` | `bucket.catalog(id, .Some(token))` |
| `new queues.Queue(id, ..)` | `let events = cloudflare.queue(id: .., name: ..)` |
| `new r2.R2EventNotification(id, ..)` | `bucket.event_notification(id, .Queue(events), rules)` |
| `new access.AccessPolicy(id, ..)` | `cloudflare.access_policy(id: .., name: .., decision: .Allow, include: ..)` |
| `$durableObject({ id: "carts", class: Cart })` | `cloudflare.durable_object(id: "carts", class_name: "Cart")` and `.DurableObject(carts)` |
| DNS records and Worker routes | `cloudflare.dns_record(...)` and `worker.route(...)` |
| Workflows and event triggers | `worker.workflow(...)` and `worker.triggers(...)` |
| Vectorize indexes and metadata indexes | `cloudflare.vectorize_index(...)` and `index.metadata(...)` |
| Artifacts namespaces and Git repositories | `cloudflare.artifacts_namespace(...)` and `source.repository(...)` |
| `container` in `$durableObject` | [The `container` option](/docs/stores) of `durable_object` or `.object` |
| `this.ctx.container.getTcpPort(8080).fetch(req)` | `cloudflare.container.fetch(8080, url, request)?` |
| `bindings` in `$worker` | `WorkerOptions.bindings`, available to handlers that need `cloudflare.Env` |
| `workerLoader()` and `env.LOADER.get(...).getEntrypoint().fetch(request)` | [`.WorkerLoader` and `cloudflare.DynamicWorker.fetch`](/docs/functions) |
| `compatibilityDate: "2026-10-12"` in `$worker` | `compatibility_date` in the options of `.worker` |
| `compatibilityFlags`, `url`, `observability`, `logpush` | `compatibility_flags`, `url`, `observability`, `logpush` |
| `PreviewsEnabled` on `WorkerSubdomain` | `previews_enabled: .Some(false)` to turn off preview URLs |
| `deployment()` | `notation.Infra.app()` and `notation.Infra.stage()` |
| `CLOUDFLARE_ACCOUNT_ID` | The same, read by `cloudflare.Provider.Program` |
| One declaration in each `runtime` module | A `runtime` file can have several functions |
| `sources.Env` and `sources.Dotenv` | [`notation.env` and `notation.dotenv`](/docs/config) |
| `Secrets: { KEY: source.credentials.value }` | `bindings: [("KEY", .Secret(source))]` |
| `state: false` | [`stateless: true`](/docs/config) in `notation.App` |
| `queue.outputRef("QueueArn")` | `notation.output("sqs-queue:orders", "QueueArn")` |
| `queue.url.map(fn)`, `all([queue.url, queue.arn])` | `queue.url().map { url: str => … }`, `notation.all([queue.url(), queue.arn()])` |
| `queue["~state"].outputRef("QueueArn")` | `notation.state_output("sqs-queue:orders", "QueueArn")` |
| `notation.config.ts` | `notation.App`, passed in `main` |

A Lambda function in TypeScript receives a batch of SQS records and decodes each one. In Blood it receives one decoded message.

When an event has the wrong shape, `decode()` throws in TypeScript, so the caller gets a 500 unless the handler catches it. In Blood the caller gets a 400.

## Switching a deployed app

Both CLIs read and write the same state, and make the same names for resources. So the Blood version of an app can take over from the TypeScript version. This is the plan for the shop's queue and API, deployed from TypeScript:

```text
$ notation plan --live
-/+ replace std/fs/Zip lambda:checkout:zip (delete, then create)
    sourceFilePath forces replacement
    filePath forces replacement
~ update aws/lambda/LambdaFunction lambda:checkout
...
Plan: 0 to create, 3 to update, 3 to replace, 0 to recreate, 0 to delete, 20 unchanged.
```

The functions get new code, because they are now Blood programs. The zip files are local files. The queues, the API, the roles and the log groups stay as they are, and so does the API's URL.

For Workers, each local file changes from a JavaScript module to a pair of modules, JavaScript and WebAssembly. Deploy updates the Worker in place. The workers.dev URL stays the same, and both versions use the same KV namespace.

To go back, restore the TypeScript declarations and plan against the same stage. Both engines can keep a known field, such as the Lambda package type, even when the next code hash is unknown. Check `replaceFields` in the JSON plan before deploying.

Use the same app name, stage and IDs in both versions. For local state, run both in the same folder or with the same `NOTATION_DATABASE_PATH`. For [shared state](/docs/config), use the same HTTPS origin.

## A TypeScript app with the Blood CLI

The Blood CLI can also deploy an app that is still in TypeScript. In a folder with a `notation.config.ts`, it asks the app for its resources instead of looking for a Blood program:

```text
                     which resources?
  notation (Blood)  ───────────────────▶  notation graph (TypeScript)
                    ◀───────────────────
                      IDs, types, dependencies

                     params of lambda:checkout,
                     given these outputs?
                    ───────────────────▶
                    ◀───────────────────
                      Role, Environment, CodeSha256
```

The TypeScript program keeps running during a deploy, because the params of a TypeScript resource can come from any function, such as `map`.

This needs `--live`. The graph includes the location of the state store. Its token stays with the TypeScript client.

## A Blood app with the TypeScript engine

Choose the engine separately from the language of the app.

```sh
notation plan --live --engine typescript
notation deploy --live --engine typescript --concurrency 4
notation plan --live --engine blood
```

The Blood CLI builds the package and pipes the declarations to `@notation/cli`. The TypeScript engine collects the original provider classes, resolves their outputs and takes the usual deployment lock. The Lambda archive keeps its executable `bootstrap`. The Worker version includes both the loader and WebAssembly.

Set [`typescript_cli`](/docs/config) to the executable and install the providers used by the app, such as `@notation/aws` and `@notation/cloudflare`. Node looks for them from the package folder. They can live in a parent folder. Keep one version of `@notation/resource` across the packages.

The default engine is Blood. A command never changes engines to recover from an error.

## The same resources

The TypeScript shop lives in `examples/shop` and the Blood shop in `blood/examples/shop`. Both declare the same 33 resources with the same types, IDs and dependencies. Build the TypeScript packages and the native CLI, then run the comparison from the repository root.

```sh
pnpm --filter shop-demo run compare
```

The command builds both shops, so install Clang, Zig, zip and `wasm-ld` first. It uses temporary SQLite databases and needs no cloud credentials. The handler files, code hashes and Lambda runtime settings differ between builds.

## Provider classes

A TypeScript app can declare its own resource classes. The Blood engine uses the class from the app to check changes and call its provider. Keep the package that exports the class installed until the last resource of its type is gone. If you remove the declaration first, both engines look up the class in the package named in state.

A Blood app can use the same classes. For example, suppose your package `@shop/stock` exports a warehouse resource from its `resources` entry point.

```blood
@derive(std.Json)
pub struct Warehouse {
    pub name: str
}

pub fn stock() -> notation.Output needs { notation.Infra } {
    let warehouses = notation.ResourceType {
        provider: "@shop/stock/resources",
        kind: "shop/stock/Warehouse",
    }
    let depot = warehouses.declare("depot", Warehouse { name: "Bristol" })
    depot.output("url")
}
```

Pass the reference returned by `stock()` to another resource. The CLI waits for the warehouse's URL. Use `depot.credential("key")` for a credential. Use `depot.state_output("url")` in a contribution if the URL is immutable and you need its value at the start of deploy.

For a class with named dependencies, pass `dependencies` to `declare` as a map from dependency names to resource IDs. For a field that collects contributions, use `depot.contribute("field", part)`. The package combines those parts. Run the app with `--live` and install the providers it declares alongside [the TypeScript CLI](/docs/config).

Both engines can rotate a [Cloudflare account token](/docs/config) and pass it to Workers and Secrets Store. A class can issue several credentials. A credential without a rotate operation needs a [manual value](/docs/cli) when a new consumer takes it.

## Stateless providers

In a [stateless app](/docs/config), name the export that implements the deploy operation. For example, if `@shop/stock/stateless` exports `sites.Warehouse`, declare the warehouse like this.

```blood
pub fn publish() -> notation.Output needs { notation.Infra } {
    let warehouses = notation.StatelessType {
        provider: "@shop/stock/stateless",
        kind: "shop/stock/Warehouse",
        driver: "sites.Warehouse",
    }
    let depot = warehouses.declare("depot", Warehouse { name: "Bristol" },
        identity: .Some(notation.Identity { name: "bristol", owner: "shop" }),
    )
    depot.output("url")
}
```

Pass `identity` for a driver defined with `named: true`. You can use the same `dependencies` map as above. A stateless driver can supply outputs and credentials during deploy. There are no outputs from a previous deploy.
