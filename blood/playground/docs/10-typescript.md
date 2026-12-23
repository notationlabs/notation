# TypeScript

This page lists what each part of the Blood version replaces.

## API

| TypeScript | Blood |
|---|---|
| `queue({ id, schema: Order })` | `aws.queue<Order>(.{ id })` |
| `deadLetterQueue: { queue: failed, maxReceiveCount: 3 }` | `dead_letter: .Some(failed.after(3))` |
| `api({ id })` | `aws.api(.{ id })` |
| `router(api).post("/orders", () => checkout)` | `api.post("/orders", checkout.deploy(..))` |
| `eventSourceMapping({ source: orders, target: () => ship })` | `orders.subscribe(ship.deploy(..))` |
| `new kv.KVNamespace(id, { config: { Title } })` | `cloudflare.kv<u64>(.{ id })`, titled `<app>--<stage>--<id>` |
| `$lambda({ id, event, env, policy })` and `handler` | A function with `@derive(aws.Lambda)` |
| `$worker({ id, bindings })` and the default export | A function with `@derive(cloudflare.Worker)` |
| `deployment()` | `notation.Infra.app()` and `notation.Infra.stage()` |
| `notation.config.ts` | `notation.App`, passed in `main` |

A Lambda function in TypeScript receives a batch of SQS records and decodes each one. In Blood it receives one decoded message.

## The same resources

`examples/shop/typescript` has the shop written in TypeScript. Both versions declare the same 22 resources, with the same types, IDs and dependencies. This prints where their plans differ:

```sh
node examples/shop/typescript/compare.mjs
```

## Not in Blood yet

- **Lambda options:** `timeout`, `memory`, `concurrency`, and the batch options of a queue mapping.
- **Worker options:** `compatibilityDate`, `url: false`, `observability`, and bindings other than KV.
- **Queue options:** all except `fifo`, `visibility_timeout` and `dead_letter`.
- **Other resources:** EventBridge, authorizers, R2, Durable Objects, containers and secrets.
- **Commands:** `viz`, `watch`, `dashboard`, `compile` and `state deploy`.
- **Planning:** drift detection, `--replace` and credentials.
- **Checks on options:** for example, TypeScript refuses a FIFO dead-letter queue on a standard queue.

`compatibilityDate` is required in TypeScript, so Blood needs a place for it. Attributes on functions can't take arguments in Blood yet, so `@cloudflare.Worker(compatibility_date: ..)` isn't possible today.
