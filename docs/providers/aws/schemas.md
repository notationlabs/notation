# Amazon EventBridge Schemas

A schema describes the events on an EventBridge bus, so that you can generate types for them. These resources store your own schemas, or let AWS find them from the events.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SchemasRegistry`](#registry-and-schema) | A group of schemas | **Untested** |
| [`SchemasSchema`](#registry-and-schema) | A schema and its versions | **Untested** |
| [`SchemasDiscoverer`](#discoverer) | The discovery of schemas from the events of a bus | **Untested** |

EventBridge Schemas is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-schemas")
```

Import the classes from the path of the service, `@notation/aws/resources/schemas`.

Each resource needs a `Description`, which can be `""`. `Tags` is an object, such as `{ team: "orders" }`, and deploy removes a tag that isn't in your code.

## Registry and schema

```ts [infra/schemas.ts]
import { SchemasRegistry, SchemasSchema } from "@notation/aws/resources/schemas";

export const registry = new SchemasRegistry("schemas:shop", {
  config: { RegistryName: "shop", Description: "Events of the shop" },
});

export const orderCreated = new SchemasSchema("schemas:order-created", {
  config: {
    RegistryName: registry.outputRef("RegistryName"),
    SchemaName: "order-created",
    Description: "A customer placed an order",
    Type: "JSONSchemaDraft4",
    Content: JSON.stringify({
      $schema: "http://json-schema.org/draft-04/schema#",
      type: "object",
      properties: { orderId: { type: "string" } },
      required: ["orderId"],
    }),
  },
});
```

`Type` is `"JSONSchemaDraft4"` or `"OpenApi3"`. `Content` has at most 100,000 characters. AWS keeps the old versions when you change it. Names can't change.

**A delete of a schema also deletes its old versions.** Before you delete a registry, check that it has no schemas from outside Notation. AWS doesn't document whether it deletes them too.

If each deploy plans the same change of `Content`, AWS returns it in another format. Write it in the format that AWS returns.

## Discoverer

A discoverer reads the events of a bus and writes their schemas to the registry `discovered-schemas`:

```ts [infra/schemas.ts]
import { SchemasDiscoverer } from "@notation/aws/resources/schemas";

export const discoverer = new SchemasDiscoverer("schemas:discoverer", {
  config: {
    SourceArn: "arn:aws:events:eu-west-1:123456789012:event-bus/orders",
    Description: "Events of the orders bus",
    CrossAccount: false,
  },
});
```

`CrossAccount` decides whether it also reads events from other accounts. `SourceArn` can't change. AWS skips events of more than 1,000 KiB, and doesn't support a bus that is encrypted with a customer managed key.

The discoverer starts when deploy creates it. Deploy doesn't start or stop it later, and doesn't notice if someone stops it.

## Permissions

Deploy needs the permissions of `schemas` to create, describe, update and delete each resource that you declare, such as `schemas:CreateRegistry`, `schemas:DescribeRegistry`, `schemas:UpdateRegistry` and `schemas:DeleteRegistry`. It also needs `schemas:TagResource` and `schemas:UntagResource`. The first discoverer of an account needs `iam:CreateServiceLinkedRole`.
