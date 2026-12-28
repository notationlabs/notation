# Queues

A Cloudflare queue stores messages until a consumer processes them or they expire. Producers such as an R2 bucket or a Worker send messages to the queue. Notation Deploy creates the queue and manages its settings.

Deploying a queue requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Queues: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare a queue

Call `notation.cloudflare.queue` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. Include the app and stage in `name` so each deployment gets its own queue:

```blood [infra/uploads.blood]
pub fn declare_uploads() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let upload_events = notation.cloudflare.queue(
        id: "queue:uploads",
        name: "$prefix--uploads",
        message_retention_period: .Some(86_400),
    )
}
```

Deploy fails when the account already has a queue with the same name. `notation.cloudflare.queue` returns the `QueueId` [output](../../core/outputs-and-contributions.md).

Deploy does not declare queue consumers or Worker queue bindings yet. Configure consumers in the Cloudflare dashboard or with Wrangler.

## Send R2 events to a queue

Pass `.Queue(upload_events)` to a bucket's [event notification](./r2.md#event-notifications) so Cloudflare sends a message whenever objects change:

```blood [infra/uploads.blood]
pub fn declare_uploads() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let upload_events = notation.cloudflare.queue(
        id: "queue:uploads",
        name: "$prefix--uploads",
        message_retention_period: .Some(86_400),
    )
    let uploads = notation.cloudflare.r2_bucket(
        id: "bucket:uploads",
        name: "$prefix--uploads",
    )
    uploads.event_notification("uploads:notify", .Queue(upload_events), [.{
        actions: [.PutObject],
    }])
}
```

Deploy creates the queue before adding the bucket's notification rules, and [`notation destroy`](../../cli/destroy.md) removes the rules before deleting the queue.

## Pause delivery

Set `delivery_paused: true` to stop delivering messages to consumers while investigating a failing consumer:

```blood [infra/uploads.blood]
let upload_events = notation.cloudflare.queue(
    id: "queue:uploads",
    name: "$prefix--uploads",
    message_retention_period: .Some(86_400),
    delivery_paused: true,
)
```

The queue still accepts new messages while paused, and messages continue to expire. Remove `delivery_paused` and deploy to resume delivery.

## Change or delete a queue

Renaming a queue or changing its delay, pause flag, or retention period updates the queue in place while keeping its `QueueId` and stored messages. Removing a setting restores its Cloudflare default. Shortening `message_retention_period` can expire messages already waiting in the queue.

Cloudflare sets the account and jurisdiction only when creating a queue. `notation plan --live` and `notation deploy --live` block changes to `jurisdiction` or `CLOUDFLARE_ACCOUNT_ID` because replacing the queue would delete its messages. To replace a queue deliberately in the same account and jurisdiction, pass `--replace` and `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)):

```sh [Terminal]
notation plan --live --replace queue:uploads --override-loss-protection queue:uploads
```

Replacement protection does not cover deletions. Removing the declaration from code and deploying, or running `notation destroy --live`, deletes the queue and its messages directly.

Cloudflare refuses to delete a queue when any of these references exist:

- A Worker has a producer binding to the queue.
- Another queue uses the queue as its dead-letter queue.
- An R2 bucket has event notification rules pointing to the queue outside the same deployment.

## Reference

### Queue

`notation.cloudflare.queue(options: QueueOptions) -> notation.Output` declares `cloudflare/queues/Queue`, derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and returns the `QueueId` output.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state |
| `name` | Required mutable queue name, unique in the account across jurisdictions |
| `jurisdiction` | Optional immutable `QueueJurisdiction` for data residency |
| `delivery_delay` | Optional delay in seconds before consumers receive new messages |
| `delivery_paused` | Optional flag stopping delivery to consumers |
| `message_retention_period` | Optional lifetime in seconds before messages expire |

`name` must be 1 to 63 lowercase ASCII letters, digits, or internal hyphens. `QueueJurisdiction` accepts `.Eu`, `.Us`, or `.Fedramp`. `delivery_delay` accepts `0` to `86,400` and defaults to `0`; producers can override it per message. `delivery_paused` defaults to `false`. `message_retention_period` accepts `60` to `1,209,600` (14 days); Cloudflare defaults to `345,600` (4 days) on Workers Paid and `86,400` (1 day) on Workers Free.

Deploy never adopts an existing queue with the same name. If a previous deploy stopped partway while creating the queue, inspect the queue and its messages in Cloudflare before deleting it and retrying (see [Recovery](../../core/recovery.md)).

`notation plan --live` detects missing queues and drift in `name`, `delivery_delay`, and `delivery_paused`. Plan checks `message_retention_period` only when your code sets it, and does not compare `jurisdiction`.

### Permissions

| Resource | Permission |
| :--- | :--- |
| `Queue` | Queues: Edit |
