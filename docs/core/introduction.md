# Introduction

Notation Deploy is a TypeScript framework for defining and deploying cloud infrastructure and serverless functions in one codebase. Resource schemas, environment variables, bindings, and secrets flow from your infrastructure definitions straight into your runtime code.

## Application structure

A Notation project separates files into **runtime** modules for colocated compute, **infra** modules for supporting cloud resources, and **shared** modules for schemas and pure helpers.

### Example: AWS API Gateway

With `@notation/aws`, you declare a Lambda function and its request schema next to the handler, then mount it onto an HTTP API.

This example uses `valibot`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("valibot")
```

::code-group

```ts [runtime/create-order.ts]
import { $lambda, apiGateway, type LambdaHandler } from "@notation/aws/lambda";
import { CreateOrder } from "../shared/schemas";

export const createOrder = $lambda({
  id: "create-order",
  timeout: 10,
  event: () => apiGateway.schema(CreateOrder),
});

export const handler: LambdaHandler<typeof createOrder> = async (event) => {
  const { body } = await createOrder.decode(event);
  return { statusCode: 201, body: JSON.stringify(body) };
};
```

```ts [infra/api.ts]
import { api, router } from "@notation/aws/api-gateway";
import { createOrder } from "../runtime/create-order";

const ordersApi = api({ id: "orders-api" });
router(ordersApi).post("/orders", () => createOrder);
```

```ts [shared/schemas.ts]
import * as v from "valibot";

export const CreateOrder = v.object({
  orderId: v.string(),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
```

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "orders-app",
  entry: "infra/api.ts",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
  defaultStage: "dev",
});
```

::

Because both sides reference `CreateOrder`, `router().post()` verifies at compile time that `createOrder` expects an API Gateway event, while `createOrder.decode(event)` validates incoming JSON at runtime.

### Example: Cloudflare Worker

With `@notation/cloudflare`, `$worker` declares bindings next to the Worker handler and propagates their runtime types straight into `env`:

::code-group

```ts [runtime/orders-worker.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { orderCache } from "../infra/storage";

export const ordersWorker = $worker({
  id: "orders-worker",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ CACHE: orderCache }),
});

export default {
  async fetch(request, env) {
    const orderId = new URL(request.url).searchParams.get("id") ?? "ord_1";
    const order = await env.CACHE.get(orderId);
    return Response.json({ orderId, order });
  },
} satisfies WorkerHandler<typeof ordersWorker>;
```

```ts [infra/storage.ts]
import { deployment } from "@notation/core";
import { kv } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const orderCache = new kv.KVNamespace("order-cache", {
  config: { Title: `${app}--${stage}--orders-cache` },
});
```

::

`WorkerHandler<typeof ordersWorker>` types `env.CACHE` as a `KVNamespace`, and `ordersWorker.url` exposes a typed URL reference you can wire into other resources.

## Dual compilation

Running `notation compile`, `plan`, `deploy`, or `watch` executes two passes so deploy-time SDKs never leak into function bundles:

- **Infrastructure build** – Evaluates `entry` and runtime declarations in Node while stripping handler bodies.
- **Runtime build** – Bundles each function entry for its target platform and replaces imported infrastructure with runtime metadata.

## Safe deployments

On the first `notation deploy`, Notation creates the [managed state store](./state.md#remote-state-managed-cloudflare-store) on Cloudflare before deploying the app to AWS. It records the resources it creates so your teammates and CI can update the same deployment.

`notation plan` compares your declarations with those records and the live resources. `notation deploy` locks the stage while it applies changes in dependency order.

If a network failure or crash interrupts a run, run the same command again. The new run skips the resources that finished and takes over a create that was cut off (see [Recovery](./recovery.md)).

## Supported providers

Notation ships dedicated packages so your project installs only the cloud providers and secret sources you deploy:

| Package | Scope |
| :--- | :--- |
| `@notation/aws` | Lambda, API Gateway, SQS, and EventBridge |
| `@notation/cloudflare` | Workers, Durable Objects, Containers, KV, R2, and Secrets |
| `@notation/std` | File and zip artefacts, environment variable and `.env` credential sources, and `/stateless` equivalents |
| `@notation/infisical` | Infisical vault credential sources |
