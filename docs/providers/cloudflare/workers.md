# Cloudflare Workers

Declare Cloudflare Workers alongside their TypeScript handlers with typed `env` bindings, service RPC entrypoints, and `workers.dev` URLs. Notation bundles each module for `workerd`, wires cross-resource bindings and secrets, and performs create-first replacements.

Workers require `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` (see [Cloudflare Overview](./overview.md)).

## Multi-binding Workers

Declare a Worker in a `runtime/` module with `$worker` and export a `default` handler typed with `WorkerHandler<typeof worker>`. Return KV namespaces, R2 buckets, [D1 databases](./d1.md), [queues](./queues.md), [Vectorize indexes](./vectorize.md), [Artifacts namespaces](./artifacts.md), credentials, Secrets Store entries, JSON objects, or plain strings from `bindings()`:

::code-group

```ts [runtime/orders.ts]
import { $worker, json, type WorkerHandler } from "@notation/cloudflare/workers";
import { orderCache, receiptsBucket, stripeKey, webhookSecret } from "../infra/orders";

export const ordersWorker = $worker({
  id: "orders",
  compatibilityDate: "2026-10-12",
  bindings: () => ({
    CACHE: orderCache,
    RECEIPTS: receiptsBucket,
    STRIPE_KEY: stripeKey,
    WEBHOOK_SECRET: webhookSecret,
    LIMITS: json({ maxItems: 50, currencies: ["USD", "EUR"] }),
    STAGE_LABEL: "prod",
  }),
});

export default {
  async fetch(_request, env) {
    const signingKey = await env.WEBHOOK_SECRET.get();
    const cached = await env.CACHE.get("latest-order");
    return Response.json({
      maxItems: env.LIMITS.maxItems,
      hasSigningKey: Boolean(signingKey),
      cached,
    });
  },
} satisfies WorkerHandler<typeof ordersWorker>;
```

```ts [infra/orders.ts]
import { deployment } from "@notation/core";
import { kv, r2, secretsStore } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

export const orderCache = new kv.KVNamespace("order-cache", {
  config: { Title: `${app}--${stage}--orders-cache` },
});

export const receiptsBucket = new r2.R2Bucket("receipts", {
  config: {
    BucketName: `${app}--${stage}--orders-receipts`,
    Jurisdiction: "default",
    StorageClass: "Standard",
  },
});

export const stripeKey = new sources.Env("stripe-key", {
  config: { key: "STRIPE_SECRET_KEY" },
}).credentials.value;

const store = new secretsStore.SecretsStore("account-store");

export const webhookSecret = new secretsStore.SecretsStoreSecret("webhook-signing-secret", {
  config: {
    Value: new sources.Env("webhook-secret", {
      config: { key: "WEBHOOK_SIGNING_SECRET" },
    }).credentials.value,
  },
  dependencies: { store },
});
```

::

Place at most one top-level `$worker` call per `runtime/` module with an object literal and a `default` export (`ExportedHandler` or `WorkerEntrypoint` subclass). Inside the `workerd` bundle, `$worker` reduces to `{ id }` and `WorkerHandler` strips `@notation/resource` types from `env` (see [Runtime Declarations](../../core/declarations.md)).

### Worker URLs

By default, every Worker gets a `workers.dev` URL exposed on `.url` (requiring an existing `workers.dev` subdomain on your Cloudflare account).

> [!CAUTION]
> **The URL is public**
>
> Anyone who has the URL can call the Worker. Check who is making the request before you return private data or change anything. Set `url: false` on a Worker that only other Workers call.

This example uses `@notation/resource`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/resource")
```

Pass `.url` into `bindings()` with `text` so a Worker can bind its own URL or another Worker's URL without dependency cycles:

```ts [runtime/api.ts]
import { text, type Derived } from "@notation/resource";
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: (): { CALLBACK_URL: Derived<string> } => ({
    CALLBACK_URL: text`${api.url}/callback`,
  }),
});

export default {
  async fetch(_request, env) {
    return Response.json({ callbackUrl: env.CALLBACK_URL });
  },
} satisfies WorkerHandler<typeof api>;
```

A Worker that binds its own URL needs the return type on `bindings`, because TypeScript can't infer the type of `api` from a function that uses `api`.

Runtime handlers cannot read `api.url` directly because outputs resolve only at deploy; always bind `.url` into `bindings()` and read it from `env`. A literal `url: false` also removes `.url` from the type.

### Worker loaders

Call `workerLoader()` inside `bindings()` to attach a Cloudflare Worker Loader binding typed as `WorkerLoader` on `env`:

```ts [runtime/runner.ts]
import { $worker, workerLoader, type WorkerHandler } from "@notation/cloudflare/workers";

export const runner = $worker({
  id: "runner",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ LOADER: workerLoader() }),
});

export default {
  async fetch(_request, env) {
    const sandbox = env.LOADER.get("sandbox", async () => ({
      compatibilityDate: "2026-10-12",
      mainModule: "index.js",
      modules: { "index.js": "export default { fetch: () => new Response('ok') }" },
    }));
    return sandbox.getEntrypoint().fetch("http://sandbox/");
  },
} satisfies WorkerHandler<typeof runner>;
```

`workerLoader()` provisions no cloud resource on its own, so deploy creates and deletes nothing for the binding itself.

## Routes

A route sends the requests for a URL pattern to a Worker. The pattern's host name must be in a [zone](https://developers.cloudflare.com/fundamentals/concepts/accounts-and-zones/#zones) of your Cloudflare account, which is a domain that Cloudflare serves DNS for. This route sends the requests for `example.com/orders/` and every path below it to the `orders` Worker:

```ts [infra/routes.ts]
import { workersRouting } from "@notation/cloudflare/resources";
import { ordersWorker } from "../runtime/orders";

export const ordersRoute = new workersRouting.WorkersRoute("route:orders", {
  config: {
    ZoneId: "023e105f4ecef8ad9ca31a8372d0c353",
    Pattern: "example.com/orders/*",
    Script: ordersWorker.scriptName,
  },
});
```

You need two things before the route works:

- **A token permission** – `CLOUDFLARE_API_TOKEN` needs the zone permission `Workers Routes: Edit`.
- **A proxied DNS record** – The host name needs a DNS record with Cloudflare's proxy turned on. Deploy doesn't check this, and without a record clients can't find the host name.

When several routes match a URL, Cloudflare uses only one of them. A route for a deeper path wins, so `example.com/orders/assets/*` wins over `example.com/orders/*`. To keep some URLs away from a Worker, add such a route without `Script`:

```ts [infra/routes.ts]
export const ordersAssets = new workersRouting.WorkersRoute("route:orders-assets", {
  config: {
    ZoneId: "023e105f4ecef8ad9ca31a8372d0c353",
    Pattern: "example.com/orders/assets/*",
  },
});
```

For other patterns, the winner can be a surprise. For example, `example.com/shop*` wins over `example.com/shop/*`, and `*example.com/*` wins over `example.com/*`. When two patterns overlap in such a way, send a request to check which Worker answers.

Deploy changes `Pattern` and `Script` on the existing route. It fails when the zone has another route with the pattern, so that it doesn't take traffic from a Worker that you deploy in another way. This also happens in these cases:

- **You changed the resource ID** – Deploy creates the route under the new ID before it deletes the old one. Change `route:orders` back to the ID that you deployed with.
- **An earlier deploy stopped while it created the route** – The error gives the ID of the route in Cloudflare. Check that the route is yours, delete it, and deploy again.
- **You moved a pattern from one route in your code to another** – Deploy changes the second route while the first one still has the pattern. Remove the pattern from the first route in one deploy, and use it in the second route in the next deploy.

**Cloudflare deletes a Worker's routes when the Worker is deleted.** This includes routes that you created outside Notation, for example in the dashboard. Deploy deletes a Worker when you remove it from your code, change its ID or replace it, and it doesn't check for such routes. Declare them as `WorkersRoute` resources, or point them at another Worker first.

## Custom domains

A custom domain sends every request for a host name to a Worker. Unlike a [route](#routes), it needs no DNS record of yours, because Cloudflare adds the record and a certificate. The host name must be the name of a zone of your Cloudflare account, or a name below it:

```ts [infra/domains.ts]
import { workersRouting } from "@notation/cloudflare/resources";
import { ordersWorker } from "../runtime/orders";

export const ordersDomain = new workersRouting.WorkersCustomDomain("domain:orders", {
  config: {
    Hostname: "orders.example.com",
    Script: ordersWorker.scriptName,
  },
});
```

`CLOUDFLARE_API_TOKEN` needs the account permission `Workers Scripts: Edit`. Cloudflare can take several minutes to serve a new host name, and deploy doesn't wait for it.

Deploy changes `Script` and the flags in place. It sets them back if someone changed them outside Notation, so it also moves the host name back to the Worker in your code. A new `Hostname` needs a new custom domain. Deploy creates that one before it deletes the old one.

Deploy never takes over a host name that is already in use. It fails in these cases:

- **The host name is a custom domain already** – This also happens if you changed the resource ID, or if an earlier deploy stopped while it created the custom domain. Change the ID back, or remove the custom domain in the Cloudflare dashboard and deploy again.
- **The host name has an A or CNAME record** – Delete the record first.

**Cloudflare deletes a Worker's custom domains when the Worker is deleted.** This includes those that you created outside Notation.

When you remove a custom domain from your code, deploy deletes it with its DNS record. It leaves the custom domain alone if someone moved it to another Worker. Cloudflare keeps the certificate in the zone, where you can delete it.

## Service RPC

Declare a `WorkerEntrypoint` subclass before `$worker`, export it as `default`, and pass it to `entrypoint` so calling Workers receive typed RPC methods on `env` instead of a plain `Fetcher`:

::code-group

```ts [runtime/orders.ts]
import { WorkerEntrypoint } from "cloudflare:workers";
import { $worker, type WorkerEnv } from "@notation/cloudflare/workers";

export type CreateOrderInput = { customerId: string; totalCents: number };

export default class OrdersService extends WorkerEntrypoint<WorkerEnv<typeof orders>> {
  async createOrder(input: CreateOrderInput) {
    return { orderId: crypto.randomUUID(), region: this.env.REGION, totalCents: input.totalCents };
  }
}

export const orders = $worker({
  id: "orders",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ REGION: "us-east" }),
  entrypoint: OrdersService,
  url: false,
});
```

```ts [runtime/api.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { orders, type CreateOrderInput } from "./orders";

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ ORDERS: orders }),
});

export default {
  async fetch(request, env) {
    const payload = (await request.json()) as CreateOrderInput;
    return Response.json(await env.ORDERS.createOrder(payload), { status: 201 });
  },
} satisfies WorkerHandler<typeof api>;
```

::

`api` never bundles `OrdersService`'s implementation. Because service bindings emit as [contributions](../../core/outputs-and-contributions.md), two Workers can bind each other or bind themselves (`SELF: api`) without creating dependency cycles.

## External Workers

Use `worker()` in `infra/` when a Worker's code comes from a custom `bundle()` or a prebuilt ES module file. Pair `import type` with `entrypointType<typeof MyEntrypoint>()` so infra code never loads `"cloudflare:workers"`.

This example uses `@notation/build`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/build")
```

::code-group

```ts [infra/webhooks.ts]
import { bundle } from "@notation/build/resources";
import { entrypointType, worker } from "@notation/cloudflare/workers";
import type WebhookIngest from "../external/webhook-ingest";

const webhookBundle = bundle({
  id: "webhook-ingest",
  platform: "workerd",
  entry: "external/webhook-ingest.ts",
});

export const webhookWorker = worker({
  id: "webhook-ingest",
  code: webhookBundle,
  compatibilityDate: "2026-10-12",
  bindings: () => ({ SOURCE: "github" }),
  entrypoint: entrypointType<typeof WebhookIngest>(),
  url: false,
});
```

```ts [infra/legacy-router.ts]
import { worker } from "@notation/cloudflare/workers";

export const legacyRouter = worker({
  id: "legacy-router",
  code: { type: "file", path: "external/router.mjs" },
  compatibilityDate: "2026-10-12",
  bindings: () => ({ MODE: "proxy" }),
});
```

::

Notation checks top-level exports statically for `workerd` compatibility and Durable Object hosts, without verifying `entrypointType` against runtime exports.

## Shared bindings

Call `addBindings()` from an `infra/` module during top-level evaluation to attach bindings to a Worker declared elsewhere:

```ts [infra/webhooks.ts]
import { addBindings } from "@notation/cloudflare/workers";
import { orders } from "../runtime/orders";
import { webhookWorker } from "./webhooks-worker";

addBindings(orders, { WEBHOOKS: webhookWorker });
```

`WorkerEnv<typeof worker>` excludes bindings added with `addBindings()`, so handlers reading those keys must narrow `env` explicitly.

## Logs

A Worker's `console.log` output and uncaught exceptions can go to three places. Each one is an option of `$worker` and `worker()`:

::table{stack}

| Option | Where the logs go | What you set up outside Notation |
| :--- | :--- | :--- |
| `observability` | Workers Logs, searchable in the Cloudflare dashboard | Nothing |
| `logpush` | The account's Logpush jobs for the `workers_trace_events` dataset | A Logpush job |
| `tailConsumers` | The `tail` handler of other Workers that you declare | Nothing |

::

Each `deploy` sets all three settings from config, and turns off an option that config leaves out. A setting changed in the Cloudflare dashboard shows as drift in the plan, and `deploy` sets it back.

The first `deploy` after you upgrade to a version of `@notation/cloudflare` with these options turns off Workers Logs, Logpush and tail consumers that were set in the Cloudflare dashboard or by `wrangler`. Add each setting that you want to keep to config before that deploy. A Worker in a gradual rollout must finish the rollout before that deploy.

### Workers Logs

Set `observability` to turn on Workers Logs for the `orders` Worker from the first example:

```ts [runtime/orders.ts]
export const ordersWorker = $worker({
  id: "orders",
  compatibilityDate: "2026-10-12",
  observability: { enabled: true, headSamplingRate: 0.1 }, // ← logs 10% of requests
  bindings: () => ({ CACHE: orderCache }),
});
```

`headSamplingRate` is the share of requests that Cloudflare logs, from `0` to `1`, and Cloudflare's default is `1`. Set it only with `enabled: true`. Notation throws when `headSamplingRate` is outside `0` to `1`, or is set with `enabled: false`. The logs appear on the Worker's **Observability** tab in the Cloudflare dashboard.

### Logpush

Set `logpush: true` to send the Worker's trace events to Logpush. Notation turns the setting on for the Worker, but it doesn't create the Logpush job. Create a job for the `workers_trace_events` dataset in the dashboard or through the Cloudflare API.

### Tail Workers

A Tail Worker receives the logs, exceptions and outcome of each invocation of another Worker. Cloudflare drops the events when a consumer has no `tail` handler, so declare the Tail Worker with one:

```ts [runtime/log-sink.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

export const logSink = $worker({
  id: "log-sink",
  compatibilityDate: "2026-10-12",
  url: false,
});

export default {
  async tail(events) {
    for (const event of events) {
      console.log(event.scriptName, event.outcome, event.logs.length);
    }
  },
} satisfies WorkerHandler<typeof logSink>;
```

Then list the Tail Worker in `tailConsumers` on the Worker that produces the events:

```ts [runtime/orders.ts]
import { logSink } from "./log-sink";

export const ordersWorker = $worker({
  id: "orders",
  compatibilityDate: "2026-10-12",
  tailConsumers: () => [logSink], // ← a function, like bindings
});
```

`tailConsumers` is a function for the same reason as `bindings`: Notation calls it after all infra modules have loaded, so `log-sink` can bind `orders` as a service while `orders` lists `log-sink`. Each tail consumer is a [contribution](../../core/outputs-and-contributions.md), as each service binding is, so these two Workers form no dependency cycle.

### Tail a deployed Worker

`wrangler tail` streams the live logs of a deployed Worker, and it needs the Worker's name in Cloudflare. Deploy names the Worker `<app>--<stage>--<id>-<instance>`, where `<instance>` is 8 random hex characters, so you can't work out the name from config. When that name is longer than 54 characters, Notation shortens it, as [Physical names](../../core/physical-names.md) describes.

Find the name with [`notation dashboard`](../../cli/dashboard.md). Select the Worker's `WorkerScript` resource, and the detail pane shows the script name. You can also find the name in the Cloudflare dashboard. For a name under 54 characters, the Workers list shows the Worker under a name that starts with `<app>--<stage>--<id>-`, such as `shop--prod--orders-`.

Then pass the name to `wrangler tail`, with the account in `CLOUDFLARE_ACCOUNT_ID`:

```sh [Terminal]
npx wrangler tail shop--prod--orders-1a2b3c4d --format pretty
```

Each Worker also has a `scriptName` output, an `OutputRef<string>` that deploy fills in. Pass it into the config of another resource as you would `url`. Worker code can't read `scriptName`, for the same reason that it can't read `url`: the value is known only at deploy.

## Runtime constraints

Worker modules run in `workerd` rather than Node.js and must follow three rules:

- **Restricted exports** – `workerd` rejects primitive top-level exports and `export * as ns`; keep constants unexported or place them in `shared/`.
- **Node built-ins** – `"nodejs_compat"` is enabled on every Worker so standard `node:` built-ins work inside bundles.
- **Infra isolation** – Never import `@notation/cloudflare/resources` or call `worker()`, `WorkerGroup`, or `addBindings()` inside runtime modules.

::dont[A Worker module exports a string]

```ts [runtime/orders.ts]
export const CACHE_PREFIX = "orders:";
//           ^^^^^^^^^^^^! runtime/orders.ts:1:14: the module exports CACHE_PREFIX, whose value is a primitive, not an object. The Worker's code exports what the module exports, and workerd doesn't start a module that exports a value other than a function, a class or an object. Move CACHE_PREFIX to another module, or don't export it.
```

::

## Stateless Workers

Deploy Workers and `workers.dev` routes without a state store by importing `workers` from `@notation/cloudflare/stateless` alongside `fs` and `sources` from `@notation/std/stateless` in stateless deployments (see [State](../../core/state.md#stateless-deployments)).

Deploy a prebuilt ES module bundle with a `version_metadata` binding, a versioned secret, and `workers.dev` preview URLs disabled:

::code-group

```ts [infra/main.ts]
import { fs, sources } from "@notation/std/stateless";
import { workers } from "@notation/cloudflare/stateless";

const code = new fs.File("code", {
  config: { filePath: "code/index.mjs" },
});

const apiKey = new sources.Env("api-key", {
  config: { key: "API_KEY", version: "r1" }, // ← bump version to rotate
});

const script = new workers.WorkerScript("api", {
  name: "shop-prod-api", // ← explicit script name; include stage yourself
  owner: "shop", // ← matched against the notation:owner:shop Worker tag
  dependencies: { code },
  config: {
    CompatibilityDate: "2026-10-12",
    Bindings: [{ type: "version_metadata", name: "VERSION" }],
    Secrets: { API_KEY: apiKey.credentials.value },
  },
});

export const route = new workers.WorkerSubdomain("route", {
  config: { PreviewsEnabled: false }, // ← defaults to true when omitted
  dependencies: { script },
});
```

```ts [notation.config.ts]
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "shop-bootstrap",
  entry: "infra/main.ts",
  defaultStage: "prod",
  state: false,
});
```

::

Before publishing, Notation reads the live Worker, its latest deployment, its newest uploaded version, and the module bundle. Deploy skips publishing when the code SHA-256, main module name, compatibility settings, bindings, and secret revisions already match. `Observability`, `Logpush`, and `TailConsumers` update Worker settings without publishing a new version, and omitting any of those settings resets it to off or empty. `WorkerSubdomain` enables `workers.dev`, updates `previews_enabled` in place, and exposes `route.outputRef("Url")`.

Stateless Workers enforce limits on ownership, concurrency, credentials, and cleanup:

- **Ownership and live-state guards** – `WorkerScript` tags newly created Workers with `notation:owner:<owner>` and fails with `Unowned Worker` before writing if an existing Worker lacks that exact single owner tag. Deploy also refuses gradual rollouts, incomplete traffic splits, rollbacks or undeployed newer uploads, unreadable or unmanaged bindings (including extra fields such as a service binding `entrypoint`), Durable Object export changes, and container-backed Durable Objects (containers require state).
- **Single writer and explicit names** – Stateless deployments take no deployment lock. Run one deployment at a time against the same Worker, and include the stage in `name` yourself when stages share an account because `--stage` does not change `name`.
- **Secret revisions** – Pass a stateless credential reference to `Secrets`. With `sources.Env`, set `version` to reuse the deployed secret without reading the environment variable. Change `version` and supply the new value to rotate it. Alternatively, `track` reads the value on each deploy to detect changes. With neither option, every deploy writes the secret. Notation records hashes of the secret names and revisions in `workers/message` (1000 bytes total), never the values themselves.
- **Manual cleanup** – Removing `WorkerScript` or `WorkerSubdomain` from code leaves the Worker and its `workers.dev` route live in Cloudflare. Delete retired Workers directly in Cloudflare.

## State coordinator

For a bundled coordinator, use the [managed Cloudflare store](../../core/state.md#remote-state-managed-cloudflare-store). To supply your own Worker bundle, use `stateCoordinator()` from `@notation/cloudflare/stateless` and connect apps to it with `state: { url, token }`.

Use the coordinator from the same release as your clients. A plain Durable server lacks the deployment lock checks and the Blood state operations. In the stateless bootstrap project, copy the bundled Worker after each package upgrade.

```sh [Terminal]
mkdir -p code
node -e 'require("node:fs").copyFileSync(require.resolve("@notation/cloudflare/coordinator"), "code/index.mjs")'
```

Declare the Worker and its token source in the bootstrap project.

::code-group

```ts [infra/main.ts]
import { stateCoordinator } from "@notation/cloudflare/stateless";
import { sources } from "@notation/std/stateless";

const token = new sources.Env("token", {
  config: { key: "STATE_TOKEN", version: "r1" },
});

export const coordinator = stateCoordinator("state", {
  name: "shop-state",
  owner: "shop",
  bundle: "code/index.mjs",
  token: token.credentials.value,
});
```

```ts [notation.config.ts]
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "state-bootstrap",
  entry: "infra/main.ts",
  defaultStage: "prod",
  state: false,
});
```

::

For the first deploy, export `STATE_TOKEN` and run `notation deploy` in the bootstrap project. To upgrade an existing coordinator, pause clients across all stages, keep the same Worker, owner, namespace and token version, then redeploy the bootstrap project. Verify the plan in a client project before resuming deployments.

`stateCoordinator(id, options)` composes a file, script, and subdomain and returns the `WorkerSubdomain` so you can read `coordinator.outputRef("Url")`:

| Resource | Configuration |
| :--- | :--- |
| `fs.File` | Reads `options.bundle` from disk and computes its SHA-256 |
| `workers.WorkerScript` | Sets `CompatibilityDate: "2026-10-12"`, `CompatibilityFlags: ["nodejs_compat"]`, `DurableObjectNamespaces: [{ id: "state", className: "State" }]`, `STATE_DO`, `VERSION`, and `STATE_TOKEN` |
| `workers.WorkerSubdomain` | Enables `workers.dev` with `PreviewsEnabled: false` |

The composed resources use IDs `<id>:code`, `<id>`, and `<id>:route`. `STATE_DO` binds the `State` Durable Object namespace, `VERSION` binds `version_metadata`, and `STATE_TOKEN` binds `options.token`.

Point stateful Notation projects at the deployed origin and export the same token in `NOTATION_STATE_TOKEN`:

```ts [app/notation.config.ts]
import { defineConfig } from "@notation/core/config";
import { sources } from "@notation/std/stateless";

const token = new sources.Env("state-token", {
  config: { key: "NOTATION_STATE_TOKEN" },
});

export default defineConfig({
  app: "shop",
  entry: "infra/main.ts",
  defaultStage: "dev",
  state: {
    url: "https://shop-state.example.workers.dev",
    token: token.credentials.value,
  },
});
```

Operating a `stateCoordinator` follows the stateless Worker rules, with additional constraints for upgrades, token rotation, and cleanup:

- **Code upgrades inherit `STATE_TOKEN`** – Keep the token's `version` unchanged to deploy a new bundle without supplying `STATE_TOKEN` again. Notation compares the `State` namespace ID before and after the update and reports an error if it changes. It has no saved ID to compare across separate runs.
- **Rotating `STATE_TOKEN`** – `STATE_TOKEN` grants access to every deployment stored on that coordinator. Bump `version` (for example, `"r1"` to `"r2"`), set the new `STATE_TOKEN`, and deploy while no stateful deployments are running so active clients do not need to reconnect mid-run. If you need dual-slot overlap during rotation, compose `workers.WorkerScript` and `workers.WorkerSubdomain` directly with `STATE_TOKEN` and `STATE_TOKEN_NEXT` secrets. The bundled coordinator accepts either token.
- **Single writer and manual cleanup** – Run one coordinator deploy at a time. Removing `stateCoordinator()` from code leaves the Worker and its Durable Object storage in place; delete the Worker directly in Cloudflare only after no projects use it.

## Reference

### `$worker` declaration

`$worker(config)` is exported from `@notation/cloudflare/workers`:

| Parameter | Description |
| :--- | :--- |
| `id` | Required immutable `string` Worker identifier |
| `compatibilityDate` | Required Cloudflare compatibility date in `YYYY-MM-DD` format |
| `compatibilityFlags` | Optional `string[]` of extra Cloudflare compatibility flags |
| `bindings` | Optional thunk returning a plain object literal of bindings |
| `url` | Optional `boolean` enabling `workers.dev` and `.url`, default `true` |
| `entrypoint` | Optional `WorkerEntrypoint` subclass typing service bindings as `Service<E>` |
| `observability` | Optional `{ enabled: boolean; headSamplingRate?: number }` for Workers Logs |
| `logpush` | Optional `boolean` that sends trace events to the account's Logpush jobs |
| `tailConsumers` | Optional thunk returning the Workers that receive this Worker's tail events |

`id` accepts `1` to `63` characters matching `[a-z0-9-]` with no leading or trailing hyphen; changing `id` replaces the Worker, and the physical `ScriptName` `<app>--<stage>--<id>-<instance>` is capped at 54 characters. `"nodejs_compat"` is always included in `compatibilityFlags`.

A Worker declared with `$worker` or `worker()` has two outputs: `url` (unless `url: false`) and `scriptName`. Both are `OutputRef<string>`, and both throw when Worker code reads them.

`bindings` must return an object literal with no object spread `...` or computed keys and is evaluated after all infra modules load. Setting literal `url: false` removes `.url` from the TypeScript type and throws on access, while a non-literal `boolean` keeps `.url` in the type and throws at evaluation when `false`. `entrypoint` must be declared in the same module before `$worker` and exported as `default`.

### `worker()` resource

`worker(config)` is exported from `@notation/cloudflare/workers` for infra modules and accepts all `$worker` options with two differences:

| Parameter | Description |
| :--- | :--- |
| `code` | Required relative file path `{ type: "file", path }` or `"workerd"` `bundle()` resource |
| `entrypoint` | Optional type-only handle returned by `entrypointType<typeof Entrypoint>()` |

`code` resolves file paths relative to the project root and rejects `"node"` bundles (see [Bundles](../../authoring/bundles.md)).

### `WorkerGroup` properties

Both `$worker` and `worker()` create a `WorkerGroup` resource group, detectable with `isWorkerGroup(value)`:

| Property | Description |
| :--- | :--- |
| `code` | Owned `std/fs/File` instance or external `Bundle` reference |
| `script` | Managed `cloudflare/workers/WorkerScript` resource instance |
| `subdomain` | Managed `cloudflare/workers/WorkerSubdomain` resource instance when `url` is not `false` |
| `containers` | Array of `{ namespaceId, image, application }` entries for container-backed Durable Objects |

`containers` holds `ContainerImage` and `ContainerApplication` instances for each container-backed namespace (see [Containers](./containers.md)).

### `WorkersCustomDomain`

`workersRouting.WorkersCustomDomain` (`cloudflare/workers-routing/WorkersCustomDomain`) is exported from `@notation/cloudflare/resources`. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`:

| Parameter | Description |
| :--- | :--- |
| `Hostname` | Immutable. Required lowercase host name, without a wildcard. Cloudflare finds its zone |
| `Script` | Required name of the Worker |
| `Enabled` | Whether requests to the host name reach the Worker. Defaults to `true`. `false` needs `PreviewsEnabled: true` |
| `PreviewsEnabled` | Whether requests to names below the host name reach the Worker's previews. Defaults to `false` |

It has the outputs `CustomDomainId`, `ZoneId`, `ZoneName` and `CertId`. Cloudflare allows 100 custom domains in a zone.

### `WorkersRoute`

`workersRouting.WorkersRoute` (`cloudflare/workers-routing/WorkersRoute`) is exported from `@notation/cloudflare/resources`:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone. A change deletes the route before it creates the new one, so a wrong ID leaves you without a route until the next deploy that succeeds |
| `Pattern` | Required URL pattern, with a path. It can start with `http://` or `https://`, and matches both without a scheme |
| `Script` | Optional name of the Worker. Without it, no Worker answers the URLs |

`*` matches any characters. It can be only at the start of the host name and at the end of the pattern. The host name must be lowercase, and can't have a port or end in a dot. The path is case sensitive. A pattern can't contain a query string. The query string of a request is part of the URL that is matched, so end the pattern with `*` to match requests that have one.

A letter outside ASCII in the path, such as `é`, doesn't match a request that sends it as `%C3%A9`, which is the form that browsers send. A pattern with `%C3%A9` doesn't match it either.

Deploy doesn't manage a route's request limit failure mode, which you can set in the Cloudflare dashboard. An update keeps the mode. A route that deploy creates again has the default mode.

### Stateless Workers reference

`@notation/cloudflare/stateless` exports `workers.WorkerScript`, `workers.WorkerSubdomain`, and `stateCoordinator`:

| Export | Options |
| :--- | :--- |
| `workers.WorkerScript` | Requires `name`, `owner`, `dependencies: { code }`, and `config` |
| `workers.WorkerSubdomain` | Requires `dependencies: { script }` and optional `config: { PreviewsEnabled?: boolean }` |
| `stateCoordinator` | Accepts `id` and `{ name, owner, bundle, token }` where `token` is a `CredentialRef<string>` |

`name` accepts 1–63 lowercase letters, digits, or hyphens with no leading or trailing hyphen, `owner` must be non-empty, and `dependencies.code` must be a stateless `fs.File`. `WorkerScript` accepts `CompatibilityDate`, `CompatibilityFlags`, `Bindings`, `DurableObjectNamespaces`, `Secrets`, `Observability`, `Logpush`, and `TailConsumers` in `config`. `PreviewsEnabled` defaults to `true` on both stateless and stateful `WorkerSubdomain`. `Bindings` on `WorkerScript` supports `version_metadata`, `plain_text`, `durable_object_namespace`, `service`, `secrets_store_secret`, `kv_namespace`, `r2_bucket`, `d1`, `queue`, `vectorize`, `artifacts`, `workflow`, `json`, and `worker_loader`.

### `WorkerEnv` binding map

Every value returned from `bindings()` maps to a `@cloudflare/workers-types` type on `WorkerEnv<typeof worker>`:

::table{stack=false}

| Binding | Type |
| :--- | :--- |
| `string` | `string` |
| `OutputRef<string>` or `Derived<string>` | `string` |
| `CredentialRef<string>` | `string` |
| `SecretsStoreSecret` | `SecretsStoreSecret` |
| `json(value)` | Inferred `T` |
| `KVNamespace` | `KVNamespace` |
| `R2Bucket` | `R2Bucket` |
| `D1Database` | `D1Database` |
| `Queue` | `Queue` |
| `VectorizeIndex` | `Vectorize` |
| `ArtifactsNamespace` | `Artifacts` |
| `$durableObject(...)` | `DurableObjectNamespace<I>` |
| `$workflow(...)` | `Workflow<Params>` |
| `$worker(...)` or `worker(...)` | `Service<E>` or `Fetcher` |
| `workerLoader()` | `WorkerLoader` |

::

Observe these binding rules:

- **Plain-text values** – Strings, `json()`, non-credential `OutputRef<string>`, and `Derived<string>` (`text`, `map`, `all`) bind as plain text stored in state and printed in `plan`; never bind secrets this way.
- **`StateRef` rejected** – Passing a `StateRef` to `bindings()` fails; use `outputRef()` instead.
- **R2 jurisdictions** – `R2Bucket` forwards non-`"default"` `Jurisdiction` values (including `OutputRef` and `Derived`, shown as unknown in `plan` until resolved); `Jurisdiction` cannot be a `CredentialRef`.
- **Durable Object hosting** – Binding a `$durableObject` and exporting its class by name (no `export *`) makes that Worker the host (see [Durable Objects](./durable-objects.md)).
- **Workflows** – Binding a `$workflow` and exporting its class by name makes that Worker run the workflow (see [Workflows](./workflows.md)).
- **`json(value)`** – Accepts JSON primitives, arrays, plain objects, and interfaces without functions; key order is not preserved.
- **Secret bindings** – `CredentialRef<string>` creates a `secret_text` binding (`string` in `env`); `SecretsStoreSecret` creates a `secrets_store_secret` binding (`await env.SECRET.get()`). Updates send only changed credentials, keep the others, and remove secrets that you removed from your code (see [Secrets](./secrets.md)). Updates also keep a secret that was never in your code, such as one from the Cloudflare dashboard or `wrangler secret put`. A secret must be in the version that serves the traffic. Deploy drops one that you only saved in a version that isn't deployed. If you later add a binding with the same name to your code, its value replaces the secret.

### `addBindings()` rules

- **Call timing** – Call `addBindings(worker, bindings)` only from an `infra/` module while infra modules load (calling inside an `onEvaluationEnd` callback or runtime module fails).
- **Unique keys** – Added binding keys cannot collide with the target Worker's own `bindings()` or another `addBindings()` call on the same Worker.
- **Type exclusion** – `WorkerEnv<typeof worker>` does not include bindings attached via `addBindings()`.

### Deployment lifecycle

- **Create-first replacements** – Replacing a Worker (`--replace` or changing `id`) creates the new script before deleting the old one, keeping traffic live if creation fails.
- **Account guard** – Changing `CLOUDFLARE_ACCOUNT_ID` on an existing Worker fails replacement checks to protect hosted Durable Objects; destroy the old stage first.
- **Existing scripts** – Creating a Worker fails if an unmanaged Cloudflare script already uses the generated `ScriptName`.
- **Dependent deletions** – Managed referencing Workers delete together with their target; unmanaged script, Pages project, or tail producer references abort deletion. A queue consumer that you added outside Notation also aborts it, so remove the consumer from the queue first.
- **Gradual rollouts** – Updates abort if two or more script versions serve non-zero traffic in Cloudflare; finish or cancel the rollout before deploying.
