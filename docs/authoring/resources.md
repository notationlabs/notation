# Resources

Build custom resource classes with `@notation/resource` to manage internal APIs, SaaS integrations, or cloud services outside first-party provider packages. Each resource class pairs a Standard Schema definition with lifecycle handlers so Notation handles validation, diffing, physical naming, recovery, and cleanup.

Install `@notation/resource` alongside any [Standard Schema V1](https://standardschema.dev) validator such as Valibot:

```sh [Terminal]
@pm.add("@notation/resource")
@pm.add("valibot")
```

## Resource definition

Define a resource class in three chained calls from `defineResource<ApiSchema>(meta)` (`resource` is an alias), then instantiate it in your infrastructure code:

::code-group

```ts [src/webhook-endpoint.ts]
import * as v from "valibot";
import { defineResource, mergeContributions, ResourceNotFoundError } from "@notation/resource";

type WebhookApi = {
  Key: { accountId: string; endpointId: string };
  CreateParams: { accountId: string; name: string; url: string; headers?: Record<string, string> };
  UpdateParams: { url: string; headers?: Record<string, string> };
  ReadResult: { status: "active" | "disabled" };
};

export const WebhookEndpoint = defineResource<WebhookApi>({
  type: "acme/webhooks/WebhookEndpoint",
  provider: "@acme/webhooks/resources",
  deletes: "delivery history",
})
  .defineSchema({
    accountId: { propertyType: "param", presence: "required", immutable: true, secondaryKey: true, value: v.string() },
    endpointId: { propertyType: "computed", presence: "required", primaryKey: true, value: v.string() },
    name: { propertyType: "param", presence: "required", immutable: true, value: v.string(), physicalName: { maxLength: 64 } },
    url: { propertyType: "param", presence: "required", value: v.pipe(v.string(), v.url()) },
    headers: { propertyType: "param", presence: "optional", value: v.record(v.string(), v.string()), collect: mergeContributions },
    status: { propertyType: "computed", presence: "required", value: v.picklist(["active", "disabled"]) },
    signingSecret: { propertyType: "credential", value: v.string() },
  } as const)
  .defineOperations({
    create: async (params) => webhookClient.createEndpoint(params),
    read: async (key) => {
      const ep = await webhookClient.getEndpoint(key.accountId, key.endpointId);
      if (!ep) throw new ResourceNotFoundError("Webhook endpoint was not found");
      return { ...key, name: ep.name, url: ep.url, headers: ep.headers, status: ep.status };
    },
    update: async (key, _patch, params) => { await webhookClient.updateEndpoint(key.accountId, key.endpointId, params); },
    delete: async (key) => { await webhookClient.deleteEndpoint(key.accountId, key.endpointId); },
  });

export type WebhookEndpointInstance = InstanceType<typeof WebhookEndpoint>;
```

```ts [infra/orders.ts]
import { WebhookEndpoint } from "../src/webhook-endpoint";

export const ordersWebhook = new WebhookEndpoint("orders-webhook", {
  config: {
    accountId: "acct_orders",
    url: "https://orders.example.com/webhooks",
  },
});
```

::

Keep these rules in mind when defining your schema and metadata:

- **Use an importable `provider` specifier** – Orphan cleanup imports the resource class from `provider` after it leaves your application code, so never use a relative path.
- **Say what a delete loses** – Set `deletes` to the name of the data, such as `"delivery history"`. `notation deploy` uses the name when it asks for approval. If your code can bring everything back, set `deletes` to `false`, so that deploy doesn't ask.
- **Pass `as const` to standalone schemas** – TypeScript needs literal inference on `propertyType`, `presence`, `primaryKey`, and `immutable` so `SchemaFromApi` and instance types stay exact.
- **Keep validators pure and durable** – Notation validates with `StandardSchemaV1<T, T>` without applying transforms or defaults, and rejects non-serialisable types such as functions or `Buffer`.

## Scoped physical names

`WebhookEndpoint` attaches `physicalName: { maxLength: 64 }` to `name`, so `ordersWebhook` omits `name` from `config`. At deploy time, Notation generates a stage-scoped name (`<app>--<stage>--orders-webhook-<instance>`), replaces the resource create-first when `name` changes, and lets dependents read it via `ordersWebhook.outputRef("name")`.

Customise the base segment or required suffix (such as `.fifo` on SQS queues) with `base` and `ending` on `PhysicalNameRule`:

```ts [src/queue-schema.ts]
import * as v from "valibot";
import type { PhysicalNameRule } from "@notation/resource";

const queueNameRule: PhysicalNameRule = {
  maxLength: 80,
  base: (resourceId) => resourceId.replace(/^sqs-queue:/, ""),
  ending: (params) => (params.fifo === true ? ".fifo" : ""),
};

export const queueNameSchema = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
  physicalName: queueNameRule,
} as const;
```

## Asynchronous polling

When provisioning takes longer than a single request, throw `ResourceOperationPendingError` with `retryAfterMs` and durable `callbackContext` so the reconciler resumes polling from where it stopped:

```ts [src/pending-example.ts]
import { ResourceOperationPendingError, type ResourceOperationContext } from "@notation/resource";

async function createWithPolling(params: { name: string }, context?: ResourceOperationContext) {
  const jobId = (context?.jobId as string | undefined) ?? (await startJob(params.name));
  const status = await pollJob(jobId);
  if (status === "running") {
    throw new ResourceOperationPendingError("Waiting for endpoint provisioning", {
      retryAfterMs: 2_000,
      callbackContext: { jobId },
    });
  }
  return { endpointId: status.endpointId };
}
```

In `create`, set `callbackContext` only once the provider call has applied. When the attempts run out, the reconciler treats a create whose last attempt carried a context as one that may have made the resource, and the next deploy looks it up.

Use `ResourceNotFoundError`, `ResourceAlreadyExistsError`, and `ResourceCreationUnknownError` to signal missing resources, takeover collisions, and uncertain timeouts.

## Creates that ask a person

Some values can only be made by a person on a web page, such as an API token that the provider has no API for. Write `create` as an async generator, and get the value with `ask`:

```ts [src/asking-example.ts]
import { ask } from "@notation/resource";

async function* createToken({ name }: { name: string }) {
  for (let problem: string | undefined; ; ) {
    const value = yield* ask({
      page: "https://dash.example.com/tokens",
      instructions: `Create a token named ${name}.`,
      problem,
    });
    const token = await verifyToken(value);
    if (token) return { tokenId: token.id, value };
    problem = "The token isn't valid.";
  }
}
```

`deploy` prints the instructions and the page, and hides the value while the person pastes it. The value is one line. Notation does not save it, so return it as a `"credential"` field for the resources that need it.

- **No answer** – The resource fails when the person leaves the value empty, or when there is no terminal, as in CI. `watch` and stateless deploys can't ask either. The next deploy asks again.
- **TypeScript engine only** – The Blood engine can't ask. With the native CLI, run `deploy --live --engine typescript` to create the resource. Later deploys can use either engine.
- **Ask before the first change** – While `create` waits, state has no record of an unfinished create. If `create` has already changed the provider and the deploy stops during the question, Notation doesn't know about that change.
- **A replace can delete first** – A delete-first replace asks after it has deleted the old resource. If nobody answers, the old resource is gone and the new one is missing until the next deploy. Set `replaceCreatesFirst` where the provider allows both to exist.
- **Another attempt asks again** – Each attempt runs `create` from the start. After an attempt that set `callbackContext`, `ask` fails with `ResourceCreationUnknownError`, so check `context` before you ask.

## Operations that run at once

Deploy and destroy run the operations of up to 10 resources at once, and `--concurrency` changes that limit. Only a dependency puts two resources in order. **An operation must not rely on being the only one that runs**, also when both resources have the same type and the same parent.

This matters when several resources share one object at the provider. Take a bucket whose lifecycle rules the provider stores as one list, so that each rule's `create` reads the list, adds its rule, and writes the list back:

| `create` of rule `a` | `create` of rule `b` | List at the provider |
| :--- | :--- | :--- |
| reads `[]` | | `[]` |
| | reads `[]` | `[]` |
| writes `[a]` | | `[a]` |
| | writes `[b]` | `[b]`, and rule `a` is lost |

Both calls succeed, so deploy reports no error. To prevent this, make each operation on the shared object wait for the one before it:

```ts [src/bucket-queue.ts]
const queues = new Map<string, Promise<unknown>>();

export function inBucketQueue<T>(bucket: string, change: () => Promise<T>): Promise<T> {
  const previous = queues.get(bucket) ?? Promise.resolve();
  const current = previous.then(change, change); // also goes on after a failure
  queues.set(bucket, current);
  return current;
}
```

`create`, `update` and `delete` each put both their read and their write inside `change`. The queue covers one process, which is enough for one deploy. It does not cover a change that another tool makes at the same time.

When the provider has a call that changes a single entry, or a write that fails if the object has changed since the read, use that instead of a queue.

## Loss protection

Add `rejectChange` to `.defineOperations(...)` to block destructive replacements or orphan deletions when a resource is removed from code:

```ts [src/bucket-guards.ts]
import type { RejectChange } from "@notation/resource";

export const refuseDeleteOrReplace: RejectChange<{ name: string; lockRetention?: boolean }> = (
  previous,
  desired,
  context,
) => {
  if (desired === undefined && previous.lockRetention) {
    return "Cannot delete a retention-locked bucket while removing it from code.";
  }
  if (context.requested) {
    return "Replacing this bucket deletes stored objects.";
  }
  return undefined;
};
```

For single-field replacement rules, attach `rejectReplace(previous, desired)` directly on the param schema item. Operators can bypass `rejectChange` during an explicit `--replace` with `--override-loss-protection <id>`.

## Derived parameters

When a downstream resource needs to compute its own parameters from another resource's outputs, chain `.requireDependencies<Deps>().deriveParams(...)` onto the resource class:

```ts [src/webhook-subscription.ts]
import * as v from "valibot";
import { defineResource } from "@notation/resource";
import type { WebhookEndpointInstance } from "./webhook-endpoint";

type SubscriptionApi = {
  Key: { endpointId: string };
  CreateParams: { endpointId: string; targetUrl: string };
  UpdateParams: { targetUrl: string };
  ReadResult: {};
};

const BaseSubscription = defineResource<SubscriptionApi>({
  type: "acme/webhooks/Subscription",
  provider: "@acme/webhooks/resources",
  deletes: false,
})
  .defineSchema({
    endpointId: { propertyType: "param", presence: "required", immutable: true, primaryKey: true, value: v.string() },
    targetUrl: { propertyType: "param", presence: "required", value: v.string() },
  } as const)
  .defineOperations({
    create: async (params) => void params,
    update: async () => undefined,
    delete: async () => undefined,
  });

export const WebhookSubscription = BaseSubscription
  .requireDependencies<{ endpoint: WebhookEndpointInstance }>()
  .deriveParams(({ deps }) => ({
    endpointId: deps.endpoint.output.endpointId,
    targetUrl: `${deps.endpoint.output.url}?primary=true`,
  }));
```

During `plan`, reading any unresolved output inside `deriveParams` marks all derived fields on that resource as unknown until apply. When you only need to pass a single output straight through without transforming it, pass `resource.outputRef(key)` in `config` instead so all other params remain exact during `plan`.

## Contributions

Adding `collect` to a `"param"` schema item – such as `collect: mergeContributions` on `WebhookEndpoint.headers` – makes the field optional in `config` and lets other modules call `resource.contribute(values)` during evaluation:

```ts [infra/orders-headers.ts]
import { text } from "@notation/resource";
import { ordersWebhook } from "./orders";

ordersWebhook.contribute({
  headers: {
    "x-service": "orders",
    "x-endpoint": text`${ordersWebhook.outputRef("name")}`,
  },
});
```

Use `mergeContributions` for plain-object maps, or write a custom `collect(items, context)` function for list-based params such as policy statements:

```ts [src/policy-collect.ts]
import * as v from "valibot";
import type { CollectContext } from "@notation/resource";

export const policySchema = {
  propertyType: "param",
  presence: "required",
  value: v.object({
    Version: v.string(),
    Statement: v.array(v.object({ Effect: v.string(), Action: v.array(v.string()), Resource: v.string() })),
  }),
  collect: (items: Array<{ Statement?: Array<{ Effect: string; Action: string[]; Resource: string }> }>, _context: CollectContext) => ({
    Version: "2012-10-17",
    Statement: items.flatMap((item) => item.Statement ?? []),
  }),
} as const;
```

Always pass values to `contribute(values)` using `` text`...` ``, `ref.map()`, and `all()` rather than the deprecated `contribute(fn, { deps })` form. Use `resource.dependOn(other)` for ordering without refs, and `resource["~state"].outputRef(key)` inside `contribute()` to break cycles with prior state outputs.

## Resource groups

Extend `ResourceGroup` to bundle `WebhookEndpoint` and `WebhookSubscription` behind one construct and deduplicate shared child resources with `this.addOnce(...)`:

```ts [src/order-webhook-group.ts]
import { ResourceGroup } from "@notation/resource";
import { WebhookEndpoint } from "./webhook-endpoint";
import { WebhookSubscription } from "./webhook-subscription";

export class OrderWebhookGroup extends ResourceGroup<{ accountId: string; url: string }> {
  readonly endpoint: InstanceType<typeof WebhookEndpoint>;

  constructor(id: string, config: { accountId: string; url: string }) {
    super("acme/webhooks/OrderWebhook", id, config);

    this.endpoint = this.add(
      new WebhookEndpoint(`${id}:endpoint`, {
        config: { accountId: config.accountId, url: config.url },
      }),
    );

    this.addOnce(WebhookSubscription, `${id}:subscription`, {
      dependencies: { endpoint: this.endpoint },
    });
  }
}
```

Every resource or child group added through `this.add(...)` or `this.addOnce(...)` can belong to only one group, and group `id` values must be unique within each group `type`.

## Stateless drivers

To support stateless deployments, wrap an existing resource class with `stateless(Source, definition)` from `@notation/resource` and export it from a `/stateless` package subpath.

A stateless driver cannot rely on stored IDs or diffs, so it reads live state from the provider, writes only when the live resource is absent or differs, and waits for confirmation before returning outputs to downstream dependents:

```ts [src/webhook-endpoint.stateless.ts]
import { ResourceOperationPendingError, stateless, validateParams } from "@notation/resource";
import { WebhookEndpoint } from "./webhook-endpoint";

export const StatelessWebhookEndpoint = stateless(WebhookEndpoint, {
  named: true,
  config: ["accountId", "url"], // ← only fields this driver can observe at the provider
  async deploy(resource, context, { name, owner }) {
    const params = { ...(await resource.getParams()), name };
    await validateParams(resource, params, "deploy");

    const read = async () => {
      const live = await webhookClient.findByName(params.accountId, name);
      if (live && live.owner !== owner) {
        throw new Error(`Endpoint ${name} is owned by ${live.owner}, not ${owner}`);
      }
      return live;
    };

    const existing = await context.until(read);
    if (existing?.url === params.url) {
      return { ...params, endpointId: existing.endpointId, status: existing.status };
    }

    if (existing) {
      const key = { accountId: params.accountId, endpointId: existing.endpointId };
      await context.change("update", (operationContext) =>
        resource.update(key, params, params, { ...key, ...existing }, operationContext),
      );
    } else {
      await context.change("create", () =>
        webhookClient.createEndpoint({ ...params, owner }),
      );
    }

    return context.until(async () => {
      const live = await read();

      if (!live || live.url !== params.url) {
        throw new ResourceOperationPendingError(`Waiting for ${name}`, { retryAfterMs: 1000 });
      }

      return { ...params, endpointId: live.endpointId, status: live.status };
    });
  },
});
```

Follow these rules when writing a stateless driver:

- **Narrow `config` to observable fields** – List only keys whose live values your driver reads and compares. TypeScript requires every mandatory key of `Source["config"]` to remain in the list, and rejects any unlisted key at both compile time and runtime.
- **Guard explicit names with `named: true`** – Set `named: true` when callers must supply `{ name, owner }` instead of a state-tracked physical name. Check `owner` before modifying an existing remote object so a typo does not overwrite an unrelated resource.
- **Reuse the resource's operations** – `WebhookEndpoint` supplies `update` to `defineOperations()`, so the driver can call `resource.update()` directly. If you omit a handler, TypeScript requires a check before calling it.
- **Route mutations and polling through `context`** – Call `context.change("create" | "update", write)` so `deployStateless` emits decision events and retries `ResourceOperationPendingError` with `callbackContext`. Call `context.until(read, confirmed, retryAfterMs)` before returning outputs so downstream resources never read stale provider state.
- **Load secrets with `context.credential(marker)`** – Credential references are accepted only on schema fields marked `sensitive: true`. Validate the marker with `isCredentialMarker(value)` and call `await context.credential(value)` only when the driver actually needs to write the secret, because `deployStateless` caches each source's loaded value once per deployment.

See [Stateless resources](../reference/resource-sdk.md#stateless-resources) for the full `stateless()` and `StatelessDeployContext` type signatures.
