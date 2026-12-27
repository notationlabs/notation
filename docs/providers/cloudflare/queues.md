# Queues

A Cloudflare queue stores messages until a consumer processes them. A producer, such as an R2 bucket or a Worker, sends the messages. Notation creates the queue and manages its settings.

Deploying a queue requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Queues: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare a queue

Declare a queue with `queues.Queue` from `@notation/cloudflare/resources`. This queue keeps a message for up to a day:

```ts [infra/uploads.ts]
import { deployment } from "@notation/core";
import { queues } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const uploadEvents = new queues.Queue("queue:uploads", {
  config: {
    QueueName: `${app}--${stage}--uploads`,
    MessageRetentionPeriod: 86_400, // ← seconds
  },
});
```

Put the app and stage in `QueueName`, because deploy fails when the account already has a queue with the name.

Notation has no resource for the consumer of a queue yet, and `$worker` can't bind a queue yet. Add the consumer in the Cloudflare dashboard or with Wrangler.

## Send R2 events to a queue

An R2 bucket can send a message to the queue when its objects change. Pass the queue's ID to an [`r2.R2EventNotification`](./r2.md#event-notifications) with `outputRef`:

```ts [infra/uploads.ts]
import { r2 } from "@notation/cloudflare/resources";

const uploads = new r2.R2Bucket("bucket:uploads", {
  config: {
    BucketName: `${app}--${stage}--uploads`,
    Jurisdiction: "default",
    StorageClass: "Standard",
  },
});

new r2.R2EventNotification("uploads:notify", {
  config: {
    QueueId: uploadEvents.outputRef("QueueId"),
    Rules: [{ Actions: ["PutObject"] }],
  },
  dependencies: { bucket: uploads },
});
```

Deploy creates the queue before it adds the bucket's rules, and `notation destroy` deletes the rules before the queue.

## Pause delivery

Set `DeliveryPaused` to stop delivery to consumers, for example while you fix a consumer that fails:

```ts [infra/uploads.ts]
export const uploadEvents = new queues.Queue("queue:uploads", {
  config: {
    QueueName: `${app}--${stage}--uploads`,
    MessageRetentionPeriod: 86_400,
    DeliveryPaused: true,
  },
});
```

The queue still accepts messages while it is paused, and messages still expire. To resume delivery, remove `DeliveryPaused` and deploy.

## Change or delete a queue

Deploy changes the name and the settings in place, and the queue keeps its ID. When you remove a setting from your code, deploy sets it back to Cloudflare's default. A new `MessageRetentionPeriod` can also apply to messages that are already in the queue, so a shorter period can delete old messages.

Cloudflare sets the jurisdiction only when it creates a queue. `notation plan` and `notation deploy` therefore fail when `Jurisdiction` or `CLOUDFLARE_ACCOUNT_ID` changes, because a replace would delete the queue's messages. To replace a queue without such a change, pass `--replace` and `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

This protection covers only a replace. When you remove the queue from your code, the next deploy deletes the queue and its messages. [`notation destroy`](../../cli/destroy.md) also deletes them.

Cloudflare refuses to delete a queue in these cases:

- A Worker has a producer binding to the queue.
- Another queue uses the queue as its dead-letter queue.
- An R2 bucket has event notification rules for the queue. When an `R2EventNotification` of the same deployment manages the rules, Notation deletes them first.

## Reference

### `Queue`

`queues.Queue` (`cloudflare/queues/Queue`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `QueueName` | Required name, unique in the account in any jurisdiction. 1 to 63 lowercase letters, digits and `-`. It can't start or end with `-` |
| `Jurisdiction` | Optional immutable region in which Cloudflare stores and processes the messages: `"eu"`, `"us"` or `"fedramp"` |
| `DeliveryDelay` | Optional seconds before a consumer can get a new message, from 0 to 86,400. `0` by default. A producer can set another delay for a message |
| `DeliveryPaused` | Optional. `true` stops delivery to consumers. `false` by default |
| `MessageRetentionPeriod` | Optional seconds after which a message expires, from 60 to 1,209,600 (14 days). On Workers Paid, the default is 345,600 (4 days). On Workers Free, it is always 86,400 (1 day) |

The output `QueueId` is the ID that Cloudflare gives the queue. Read it with `.outputRef("QueueId")`.

Deploy fails when the account already has a queue with the name, so it never takes over a queue that was created outside Notation. If a deploy stops while it creates the queue, the next deploy can fail this way too, and `notation destroy` doesn't delete that queue. Delete it at Cloudflare, then deploy again.

`notation plan` finds a queue that was deleted outside Notation, and a name or setting that was changed there. It doesn't compare the jurisdiction. It also doesn't compare the retention period when your code doesn't set `MessageRetentionPeriod`.
