# Workers for Platforms

Workers for Platforms runs code that your customers write. Each customer's code is a Worker of its own, called a user Worker, in a dispatch namespace. It is a paid product.

> `DispatchNamespace` is **Untested**. Notation's test account doesn't have Workers for Platforms, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a namespace, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying a namespace requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Workers Scripts Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Dispatch namespace

Declare a namespace with `workersForPlatforms.DispatchNamespace` from `@notation/cloudflare/resources`:

```ts [infra/customers.ts]
import { deployment } from "@notation/core";
import { workersForPlatforms } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const customers = new workersForPlatforms.DispatchNamespace(
  "namespace:customers",
  { config: { NamespaceName: `${app}--${stage}--customers` } },
);
```

Notation doesn't manage the user Workers in the namespace, and can't bind the namespace to a Worker yet.

By default, user Workers are untrusted. Each has a cache of its own and can't read `request.cf`. **Set `TrustedWorkers: true` only if you control the code**, because trusted Workers share a cache and could show one customer's responses to another. Deploy the user Workers again after you turn it on.

## Change or delete a namespace

Deploy changes `TrustedWorkers` in place. It refuses a new `NamespaceName`. Declare a second namespace instead, deploy the user Workers there and change the binding, then remove the first one.

> **Deleting a namespace can delete its user Workers.** Cloudflare doesn't document what happens to them. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

Deploy never takes over an existing namespace. If a deploy stops while it creates one, the next deploy can't tell who made it and refuses too. Check the namespace in Cloudflare, and delete it there only if it is yours.

## Reference

`workersForPlatforms.DispatchNamespace` (`cloudflare/workers-for-platforms/DispatchNamespace`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `NamespaceName` | Required, immutable name of 1 to 256 characters (`[a-z0-9_-]`), unique in the account. It can't start with `-` |
| `TrustedWorkers` | Whether user Workers can read `request.cf` and share a cache. Defaults to `false` |
