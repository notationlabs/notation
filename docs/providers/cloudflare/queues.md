# Queues

A Cloudflare queue stores messages until a consumer processes them. A producer, such as an R2 bucket or a Worker, sends the messages. Notation creates the queue and its consumer, subscribes the queue to events of Cloudflare services, and manages their settings and the queue's tags.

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

## Send messages from a Worker

Return the queue from `bindings()`. Deploy then creates the queue before the Worker, and `env.UPLOADS` has the type `Queue`:

```ts [runtime/api.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { uploadEvents } from "../infra/uploads";

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ UPLOADS: uploadEvents }),
});

export default {
  async fetch(request, env) {
    await env.UPLOADS.send({ path: new URL(request.url).pathname });
    return new Response(null, { status: 202 });
  },
} satisfies WorkerHandler<typeof api>;
```

The same Worker can also be the queue's consumer.

## Process messages with a Worker

A consumer connects a queue to what processes its messages, and a queue can have only one. For a Worker, first export a `queue` handler. Cloudflare calls the handler with a batch of messages:

```ts [runtime/uploads.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

export const uploadsWorker = $worker({
  id: "uploads",
  compatibilityDate: "2026-10-12",
});

export default {
  async queue(batch) {
    for (const message of batch.messages) {
      console.log("upload", message.body);
    }
  },
} satisfies WorkerHandler<typeof uploadsWorker>;
```

Then declare the consumer with `queues.QueueConsumer`. This consumer also has a dead-letter queue, which gets each message that still fails after its last retry:

```ts [infra/uploads.ts]
import { uploadsWorker } from "../runtime/uploads";

const failedUploads = new queues.Queue("queue:failed-uploads", {
  config: { QueueName: `${app}--${stage}--failed-uploads` },
});

new queues.QueueConsumer("consumer:uploads", {
  config: {
    QueueId: uploadEvents.outputRef("QueueId"),
    Type: "worker",
    ScriptName: uploadsWorker.scriptName,
    DeadLetterQueue: failedUploads.outputRef("QueueName"),
    MaxRetries: 5,
  },
});
```

- `ScriptName` also takes the `scriptName` of a [`worker()`](./workers.md#external-workers), or `script.outputRef("ScriptName")` of a `workers.WorkerScript`. Deploy fails when the Worker has no `queue` handler.
- Take the name of the dead-letter queue from its `Queue`, as in the example. If no queue has the name, Cloudflare creates one, and `notation destroy` doesn't delete it.
- Without `DeadLetterQueue`, Cloudflare deletes a message after its last retry.

## Pull messages over HTTP

A consumer of the type `http_pull` lets a program outside Cloudflare fetch the messages. This consumer hides a message from other clients for a minute after a client pulled it:

```ts [infra/uploads.ts]
new queues.QueueConsumer("consumer:uploads", {
  config: {
    QueueId: uploadEvents.outputRef("QueueId"),
    Type: "http_pull",
    VisibilityTimeoutMs: 60_000,
  },
});
```

The program pulls and acknowledges messages through [Cloudflare's REST API](https://developers.cloudflare.com/queues/configuration/pull-consumers/).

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

## Send events of Cloudflare services to a queue

Some Cloudflare services report what happens in them as events, such as the start of a workflow's instance or a failed build of a Worker. An event subscription sends the events that you choose to a queue. This one sends an event each time that an instance of the `orderReport` workflow from [Workflows](./workflows.md#declare-a-workflow-for-a-workerscript) completes or fails with an error:

```ts [infra/orders.ts]
import { queues } from "@notation/cloudflare/resources";

const reportEvents = new queues.Queue("queue:report-events", {
  config: { QueueName: `${app}--${stage}--report-events` },
});

new queues.QueuesEventSubscription("events:order-report", {
  config: {
    SubscriptionName: `${app}--${stage}--order-report`,
    QueueId: reportEvents.outputRef("QueueId"),
    Source: {
      Type: "workflows.workflow",
      WorkflowName: orderReport.outputRef("WorkflowName"), // ← deploy creates the workflow first
    },
    Events: ["instance.completed", "instance.errored"],
  },
});
```

To get the build events of a Worker instead, use its `scriptName` in the source:

```ts
Source: { Type: "workersBuilds.worker", WorkerName: api.scriptName },
Events: ["build.failed"],
```

- Each event is a message in the queue, so process it with a [consumer](#process-messages-with-a-worker).
- `Events` takes short names, such as `instance.errored`. Cloudflare's documentation lists the [events of each source](https://developers.cloudflare.com/queues/event-subscriptions/events-schemas/) with their full names, such as `cf.workflows.workflow.instance.errored`. Deploy fails when the source doesn't have an event.
- Take the name of a Worker from its declaration. Cloudflare doesn't check `WorkerName`, so a subscription with a wrong name is created too.
- Put all events of a workflow, or of a Worker's builds, in one subscription. Cloudflare refuses a second subscription for the same one, also for another queue.

To stop the events for a while, set `Enabled` to `false`.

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

## Tags

Declare a `queues.QueueTags` to label a queue, such as with the team that owns it, for Cloudflare's [Resource Tagging](https://developers.cloudflare.com/resource-tagging/). A queue has one set of tags, so put all of them in one resource:

```ts [infra/uploads.ts]
new queues.QueueTags("tags:uploads", {
  config: {
    QueueId: uploadEvents.outputRef("QueueId"),
    Tags: { team: "platform", environment: stage },
  },
});
```

The `CLOUDFLARE_API_TOKEN` also needs the **Tag Write** permission on the account.

Deploy fails when the queue already has tags, so it doesn't replace tags that were set outside Notation. Don't set tags elsewhere while a deploy creates the resource, because Cloudflare can then accept both changes and keep only one of them. Once deploy has set the tags, it sets back tags that change elsewhere, and removes tags that were added elsewhere. Removing the resource deletes the tags. Cloudflare keeps the tags of a deleted queue, so [`notation destroy`](../../cli/destroy.md) deletes the tags before the queue.

Deploy also fails when you change the resource's `id`, because the queue still has the tags of the old `id`. To change it, deploy without the resource, then add it with the new `id` and deploy again. The queue has no tags between the two deploys.

## Change or delete a queue

Deploy changes the name and the settings in place, and the queue keeps its ID. When you remove a setting from your code, deploy sets it back to Cloudflare's default. A new `MessageRetentionPeriod` can also apply to messages that are already in the queue, so a shorter period can delete old messages.

Cloudflare sets the jurisdiction only when it creates a queue. `notation plan` and `notation deploy` therefore fail when `Jurisdiction` or `CLOUDFLARE_ACCOUNT_ID` changes, because a replace would delete the queue's messages. To replace a queue without such a change, pass `--replace` and `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

This protection covers only a replace. When you remove the queue from your code, the next deploy deletes the queue and its messages. [`notation destroy`](../../cli/destroy.md) also deletes them.

Cloudflare deletes the consumer of a queue with the queue. It refuses to delete a queue in these cases:

- A Worker has a producer binding to the queue. When you remove the queue and its binding from your code together, Notation first deploys the Worker without the binding. A replace of the queue with `--replace` fails while a Worker binds it, so remove the binding and deploy first.
- The consumer of another queue uses the queue as its dead-letter queue. When a `QueueConsumer` of the same deployment does, Notation first removes the dead-letter queue from the consumer, or deletes the consumer.
- An R2 bucket has event notification rules for the queue. When an `R2EventNotification` of the same deployment manages the rules, Notation deletes them first.

## Change or delete a consumer

Deploy changes the dead-letter queue and the settings in place, and sets a setting that you remove from your code back to its default. Cloudflare can't change `Type` or `ScriptName`, so Notation deletes the consumer and creates another one. The queue isn't deleted, but it has no consumer for a moment.

Deploy fails when the queue already has a consumer that Notation didn't create. It also fails when you change the ID of the `QueueConsumer`. In that case, deploy without the consumer first, then add it with the new ID and deploy again.

## Change or delete an event subscription

Deploy changes the name, the queue, the events and `Enabled` in place. Cloudflare can't change the source, so Notation deletes the subscription and creates another one. Events that happen between the two can be lost. Events that are already in the queue stay there.

Deploy fails when the source already has a subscription that Notation didn't create. It also fails when you change the ID of the `QueuesEventSubscription`. In that case, deploy without the subscription first, then add it with the new ID and deploy again.

Cloudflare keeps a subscription when its queue, workflow or Worker is deleted. `notation destroy` deletes the subscription first. A replace of the workflow with `--replace` also deletes the subscription, and creates it again for the new workflow.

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

### `QueueConsumer`

`queues.QueueConsumer` (`cloudflare/queues/QueueConsumer`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `QueueId` | Required immutable ID of the queue, such as the `QueueId` output of a `Queue`: 32 hexadecimal digits in lower case. The queue's name isn't accepted |
| `Type` | Required immutable type: `"worker"` or `"http_pull"` |
| `ScriptName` | Immutable name of the Worker that gets the messages. Required for `worker`, and refused for `http_pull` |
| `DeadLetterQueue` | Optional name of the queue that gets a message after its last retry. It must have the same jurisdiction as the consumer's queue |
| `BatchSize` | Optional most messages in a batch, from 1 to 100. `10` by default |
| `MaxRetries` | Optional number of retries of a message, from 0 to 100. `3` by default |
| `RetryDelay` | Optional seconds before a message is retried, from 0 to 86,400. `0` by default. It doesn't apply when an HTTP client asks for a retry, so the client has to send its own `delay_seconds` |
| `MaxConcurrency` | Optional most invocations of the Worker at the same time, from 1 to 250. Without it, Cloudflare scales them. Only for `worker` |
| `MaxWaitTimeMs` | Optional milliseconds that Cloudflare waits for a batch to fill, from 0 to 60,000. `5000` by default. Only for `worker` |
| `VisibilityTimeoutMs` | Optional milliseconds for which other clients don't get a message that a client pulled, from 0 to 43,200,000 (12 hours). `30000` by default. Only for `http_pull` |

The output `ConsumerId` is the ID that Cloudflare gives the consumer.

`notation plan` fails when the config has a parameter of the other type, or when a `worker` consumer has no `ScriptName`. It finds a consumer that was deleted outside Notation, and each parameter that was changed there, also one that your code doesn't set.

If Notation loses the reply while creating a consumer, it looks for a single consumer of the requested type that wasn't listed before the request. For a Worker consumer the script name must also match. If another writer creates an identical consumer during the request, Notation cannot tell them apart.

If the process stopped before saving the ID, the next deploy can report an existing consumer. Check the queue, consumer type and attached Worker in Cloudflare. Remove the consumer and retry only if you can confirm the interrupted deploy created it. Leave another application's consumer in place.

### `QueuesEventSubscription`

`queues.QueuesEventSubscription` (`cloudflare/queues/QueuesEventSubscription`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `SubscriptionName` | Required name of up to 256 characters. It doesn't have to be unique |
| `QueueId` | Required ID of the queue that gets the events, such as the `QueueId` output of a `Queue`: 32 hexadecimal digits in lower case. The queue's name isn't accepted |
| `Source` | Required immutable source of the events, as an object with a `Type` and the parameter that the type needs |
| `Events` | Required list of at least one event, by its short name, such as `instance.started`. Cloudflare keeps the order, so a new order is a change |
| `Enabled` | Optional. `false` stops new events. `true` by default |

`Source` has one of these forms:

| `Type` | Parameter |
| :--- | :--- |
| `workflows.workflow` | `WorkflowName`: the name of a workflow, which must exist |
| `workersBuilds.worker` | `WorkerName`: the name of the Worker whose builds send events |
| `workers.script` | `ScriptTag`: the tag of a Worker's script |
| `workersAi.model` | `ModelName`: the name of a Workers AI model |
| `browserRun`, `images`, `kv`, `r2`, `superSlurper`, `vectorize` | None |

Notation's tests cover only `workflows.workflow` and `workersBuilds.worker`. The other forms follow Cloudflare's API reference.

The output `SubscriptionId` is the ID that Cloudflare gives the subscription.

`notation plan` finds a subscription that was deleted outside Notation, and each parameter that was changed there. If a deploy stops while it creates the subscription, the next deploy can fail because the source already has one. Delete that subscription at Cloudflare if you can confirm that the interrupted deploy created it, then deploy again.

### `QueueTags`

`queues.QueueTags` (`cloudflare/queues/QueueTags`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `QueueId` | Required immutable ID of the queue, such as the `QueueId` output of a `Queue`: 32 hexadecimal digits in lower case. The queue's name isn't accepted |
| `Tags` | Required object of 1 to 25 tags. A key has 1 to 256 letters or digits of any script, `_`, `.` or `-`, and is case-sensitive. A value is a string of up to 1024 characters, which can be empty |

Write an accented letter in a key as one character, because Cloudflare refuses a letter that is followed by a combining accent. Replacing the queue with `--replace` deletes the tags first and sets them again on the new queue.
