# TypeScript

This page lists what each part of the Blood version replaces.

## API

| TypeScript | Blood |
|---|---|
| `queue({ id, schema: Order })` | A service with `@derive(aws.Queue)`, declared with `Orders.queue()`. Without a service, `aws.queue<Order>(id: ..)` |
| `infra/consumed.ts`, a function that declares resources | `infra/consume.blood`, the same |
| `deadLetterQueue: { queue: failed, maxReceiveCount: 3 }` | `orders.dead_letters(failed, after: 3)` |
| `api({ id })` | `aws.api(id: ..)` |
| `router(api).post("/orders", () => checkout)` | `api.post("/orders", runtime.checkout.lambda(..))` |
| `eventSourceMapping({ source: orders, target: () => ship })` | `orders.subscribe(runtime.ship.lambda(..))` |
| `new kv.KVNamespace(id, { config: { Title } })` | A service with `@derive(cloudflare.Kv)`, declared with `ViewCounts.kv()` and titled `<app>--<stage>--<id>` |
| `event.pathParameters?.item` | A parameter, `item: str` |
| `event.queryStringParameters?.quantity` | A parameter, `quantity: Option<u64>` |
| `event.headers["x-tenant"]` | A parameter with `@aws.Lambda(header: "X-Tenant")` |
| `checkout.decode(event)`, for the body | A parameter that is a struct, `order: shop.Order` |
| `$lambda({ id, event })` and `handler` | A function with `@derive(aws.Lambda)` |
| `env` and `policy` in `$lambda` | The `needs` row of the function |
| `return { statusCode: 409, body }` | `fail shop.SoldOut { item }`, with the status on the error |
| `return { batchItemFailures }` | `fail`, in a function that a queue calls |
| `reportBatchItemFailures: true` | Always on |
| `timeout`, `memory` and `concurrency` in `$lambda` | The options of `lambda_with` |
| `eventBus({ id })` and `eventBridge.schema(detail)` | A service with `@derive(aws.EventBus)`, declared with `OrderEvents.event_bus()` |
| `rule({ pattern, target })` | `events.order_placed.matching(..).subscribe(..)` |
| `schedule(..)` | `aws.rate(1, .Day).subscribe(..)` and `aws.cron(..)` |
| `jwtAuthorizer({ issuer, audience })` and `authSchema(claims)` | `api.jwt_authorizer<Customer>(..)`, and a struct with `@derive(aws.Claims)` |
| `$worker({ id })` and the default export | A function with `@derive(cloudflare.Worker)` |
| `bindings` in `$worker` | The `needs` row of the function |
| `compatibilityDate: "2026-10-12"` in `$worker` | `compatibility_date` in the options of `.worker` |
| `deployment()` | `notation.Infra.app()` and `notation.Infra.stage()` |
| `CLOUDFLARE_ACCOUNT_ID` | The same, read by `cloudflare.Provider.Program` |
| One declaration in each `runtime` module | A `runtime` file can have several functions |
| `notation.config.ts` | `notation.App`, passed in `main` |

A Lambda function in TypeScript receives a batch of SQS records and decodes each one. In Blood it receives one decoded message.

When an event has the wrong shape, `decode()` throws in TypeScript, so the caller gets a 500 unless the handler catches it. In Blood the caller gets a 400.

## The same resources

`examples/shop/typescript` has the shop written in TypeScript. Both versions declare the same 33 resources, with the same types, IDs and dependencies. This prints where their plans differ:

```sh
node examples/shop/typescript/compare.mjs
```

## Not in Blood yet

- **Lambda functions from other code:** `lambda({ code, handler, runtime })`.
- **Worker options:** `compatibilityFlags`, `url: false`, `observability`, and bindings other than KV.
- **Requests:** cookies, a body that isn't JSON, and the raw event.
- **Responses:** headers, and a status other than 200 without an error.
- **Queue messages:** text or a number as the whole message.
- **Other resources:** Durable Objects, containers and secrets. R2 has operations, but no function that declares a bucket.
- **EventBridge:** `once` schedules, and patterns for the region, the account or the resources of an event.
- **Simulator:** events and tokens.
- **Commands:** `viz`, `watch`, `dashboard`, `compile` and `state deploy`.
- **Workers:** a Blood function can be declared as a Worker, but not built for Cloudflare.
- **Planning:** showing drift in `plan`, `--replace` and credentials.
- **State:** Blood keeps the state in a file. It can't read the state of an app that TypeScript deployed.
