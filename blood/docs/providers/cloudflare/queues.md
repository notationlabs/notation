# Queues

A Cloudflare queue holds messages until a consumer processes them or the messages expire. For example, an R2 bucket can send a message for each upload so a consumer can generate a preview.

Set `CLOUDFLARE_ACCOUNT_ID` and give `CLOUDFLARE_API_TOKEN` the **Queues Edit** permission. See [Cloudflare](./overview.md#credentials) for the additional permissions an R2 bucket needs.

## Declare a queue

Use `cloudflare.queue` in an infrastructure function that `needs { cloudflare.Infra }`. Include the app and stage in the name so that each deployment gets its own queue. This queue keeps each message for up to a day.

```blood [infra/uploads.blood]
let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
let events = cloudflare.queue(
    id: "queue:uploads",
    name: "$prefix--uploads",
    message_retention_period: .Some(86_400),
)
```

The return value is the `QueueId` output. When switching from TypeScript, keep the resource ID you passed to `new queues.Queue` and the same queue name.

## Send R2 events to a queue

Pass `.Queue(events)` to [the bucket's notification](./r2.md#event-notifications). Notation creates the queue before adding the rules and removes the rules before deleting the queue.

```blood [infra/uploads.blood]
let uploads = cloudflare.r2_bucket(id: "bucket:uploads", name: "$prefix--uploads")
uploads.event_notification("uploads:notify", .Queue(events), [.{
    actions: [.PutObject],
}])
```

Configure a consumer through the Cloudflare dashboard or Wrangler. Notation doesn't yet declare queue consumers or Worker queue bindings.

## Pause delivery

Add `delivery_paused: true` to the queue declaration and deploy. Cloudflare still accepts messages and expires old ones while delivery is paused. Remove the setting and deploy to resume delivery.

## Change or delete a queue

Renaming the queue keeps its ID and messages. Removing a setting restores its Cloudflare default. A shorter retention period can expire messages already in the queue.

Cloudflare fixes the account and jurisdiction at creation. If either changes, plan and deploy stop to protect the messages. For a deliberate replacement in the same account and jurisdiction, use [`--replace` and `--override-loss-protection`](../../cli/deploy.md).

**Removing the declaration and deploying deletes the queue and its messages.** So does [destroy](../../cli/destroy.md). Cloudflare refuses the deletion while a Worker binding, another queue's dead-letter setting or an R2 notification still refers to the queue. Remove any references outside the deployment first.

## Reference

| Argument | Meaning |
| --- | --- |
| `id` | Resource ID within the deployment |
| `name` | Unique within the account, across jurisdictions. Use 1 to 63 lowercase letters, digits and internal hyphens |
| `jurisdiction` | Optional `.Some(.Eu)`, `.Some(.Us)` or `.Some(.Fedramp)` |
| `delivery_delay` | Seconds before delivery, from 0 to 86,400. Defaults to 0. A producer can override it for a message |
| `delivery_paused` | Stop delivery to consumers. Defaults to `false` |
| `message_retention_period` | Optional lifetime in seconds, from 60 to 1,209,600. The default depends on your Cloudflare plan |

A live plan checks for a missing queue and changes to the name, delay and pause setting. It compares retention only when you set it. It skips the immutable jurisdiction.

Deploy refuses to adopt a queue with the same name. If a deployment stopped while creating the queue, inspect the queue and its messages before deleting it and trying again. See [Recovery](../../core/recovery.md).
