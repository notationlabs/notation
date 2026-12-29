# Queues

A Cloudflare queue stores messages until a consumer processes them or they expire. Producers such as an R2 bucket or a Worker send messages to the queue. Notation Deploy manages the queue, its consumer and its tags.

Deploying a queue requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Queues: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare a queue

Call `notation.cloudflare.queue` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. Include the app and stage in `name` so each deployment gets its own queue:

```blood [infra/uploads.blood]
pub fn declare_uploads() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let upload_events = notation.cloudflare.queue(
        id: "uploads",
        name: "$prefix--uploads",
        message_retention_period: .Some(86_400),
    )
}
```

Deploy fails when the account already has a queue with the same name. `queue` returns a `Queue` handle. Use `upload_events.queue_id()` for the `QueueId` [output](../../core/outputs-and-contributions.md) and `upload_events.name()` for `QueueName`. Pass the handle itself to Worker bindings and R2 notifications.

## Send and receive messages in a Worker

This Worker accepts a job ID from the query string, queues a JSON message, and records completion in KV. It has two entry points. Cloudflare calls `submit` for an HTTP request and `process_jobs` for a batch of messages.

In the [Cloudflare quickstart](./overview.md#quickstart) app, save this as `infra/jobs.blood`. In `main.blood`, call `jobs_infra()` immediately after `infra()` inside the existing `provide` block. Keep the original `infra()` so the status Worker and its stores stay in the deployment.

```blood [infra/jobs.blood]
namespace orders

@derive(std.Json)
pub struct Job {
    pub id: str
}

@derive(notation.cloudflare.Worker)
pub fn submit(id: str) -> str needs { notation.cloudflare.Env } fails { notation.cloudflare.QueueSendError } {
    notation.cloudflare.queue_send("JOBS", Job { id: id.clone() })?
    "queued"
}

@derive(notation.cloudflare.QueueHandler)
pub fn process_jobs(batch: notation.cloudflare.QueueBatch<Job>) needs { notation.cloudflare.Env } {
    for message in batch.messages {
        notation.cloudflare.kv_put("STATUS", message.body.id, "processed")
    }
}

pub fn jobs_infra() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let jobs = notation.cloudflare.queue(id: "jobs", name: "$prefix--jobs")
    let status = notation.cloudflare.kv_namespace(id: "status", title: "$prefix--status")
    let api = submit.worker(
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("JOBS", .Queue(jobs)), ("STATUS", .Kv(status))],
        methods: [process_jobs.queue()],
    )
    let _ = jobs.consumer("consumer:jobs", .{ target: .Worker(api.script_name()) })
}
```

The `.Queue(jobs)` binding gives the Worker permission to send. The consumer connects the queue to the Worker's `queue` handler. A separate consumer Worker can use `notation.cloudflare.worker("processor", .Entrypoint, ...)` with `methods: [process_jobs.queue()]` and no fetch handler.

`queue_send(name, body, delay_seconds)` accepts any JSON-encodable body. Omit the delay to use the queue's default or pass `.Some(0)` for immediate delivery. A failed send raises `QueueSendError { name, message }`.

`QueueBatch<T>` contains the queue name in `queue` and a vector of `messages`. Each message has an `id`, an ISO timestamp string in `timestamp`, an attempt count in `attempts` starting at one, and a `body` decoded as `T`. A successful return acknowledges the batch. A decoding or handler failure retries the entire batch up to the consumer's retry limit. Make repeated processing safe, as the example does by writing the same status to the same key.

Run `sim GET 'submit?id=42'` to follow the send through the handler to KV. [The simulator](../../cli/sim.md) delivers one message at a time. To test a larger batch, supply the batch directly to `sim queue:submit`.

### Add a database and a secret

To give the same Worker a [D1 database](./d1.md) and a [tracked secret](../../core/secrets.md#change-tracking), add these declarations before `let api = submit.worker(...)` in `jobs_infra()`.

```blood [infra/jobs.blood]
let db = notation.cloudflare.d1_database(id: "database:orders", name: "$prefix--orders")
let payment = notation.dotenv(id: "payment", path: ".env", key: "PAYMENT", track: .Some(.Hmac))
```

Keep the two existing bindings and add the new ones in the same list.

```blood [infra/jobs.blood]
bindings: [("JOBS", .Queue(jobs)), ("STATUS", .Kv(status)), ("DB", .D1(db)), ("PAYMENT", .Secret(payment))],
```

Give the Cloudflare token **D1: Edit**. Put `PAYMENT` in the ignored `.env` file and export the same private `NOTATION_TRACK_KEY` in each deployer's shell. Run `notation plan --live` and review the changes before `notation deploy --live`. This provisions an empty database and binds the secret. The example handler still writes to KV.

## Configure the consumer

A queue can have one consumer. To move jobs that exhaust their retries to a dead-letter queue, replace the consumer declaration above with the following.

```blood [main.blood]
let failed = notation.cloudflare.queue(id: "failed", name: "$prefix--failed")
let _ = jobs.consumer("consumer:jobs", .{
    target: .Worker(api.script_name()),
    dead_letter_queue: .Some(.Queue(failed)),
    max_retries: .Some(5),
    retry_delay: .Some(30),
})
```

Use the same jurisdiction for both queues. Without a dead-letter queue, Cloudflare discards the message after its final attempt. You can refer to an external queue with `.Name("existing-queue")`. Check the name first. Cloudflare creates a missing queue and Deploy has no record of it.

For applications that pull messages through the HTTP API, use an HTTP pull consumer instead of a Worker.

```blood [main.blood]
let _ = jobs.consumer("consumer:jobs", .{
    target: .HttpPull,
    visibility_timeout_ms: .Some(60_000),
})
```

Deploy updates settings and dead-letter routing in place. Removing a setting restores its default. Changing the consumer type or Worker replaces the consumer, leaving the queue briefly without one. Deploy refuses to take over an existing consumer. To change its resource ID, deploy once without the consumer, then deploy with the new ID.

If Notation loses the reply while creating a consumer, it looks for a single consumer of the requested type. For a Worker consumer the script name must also match. If another writer creates an identical consumer during the request, Notation cannot tell them apart.

If the process stopped before saving the ID, the next deploy can report an existing consumer. Check the queue, consumer type and attached Worker in Cloudflare. Remove the consumer and retry only if you can confirm the interrupted deploy created it. Leave another application's consumer in place.

## Tag a queue

```blood [main.blood]
jobs.tags("tags:jobs", [("team", "orders"), ("stage", notation.Infra.stage())])
```

Put all tags in one declaration. Deploy refuses to overwrite tags it did not create. Once it manages the tags, Deploy restores the complete set on each change and removes any extra tags. Cloudflare keeps tags after a queue is deleted, so Deploy removes tags before deleting or replacing the queue. To change the tag resource ID, deploy without the tags first.

Use 1 to 25 distinct, case-sensitive keys. Each key can have 1 to 256 letters, decimal digits, underscores, periods or hyphens. Cloudflare checks non-ASCII characters. Values can be empty and can have up to 1024 characters without a null character.

## Send R2 events to a queue

Pass `.Queue(upload_events)` to a bucket's [event notification](./r2.md#event-notifications) so Cloudflare sends a message whenever objects change:

```blood [infra/uploads.blood]
pub fn declare_uploads() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let upload_events = notation.cloudflare.queue(
        id: "uploads",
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
    id: "uploads",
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
notation plan --live --replace cloudflare:queue:uploads --override-loss-protection cloudflare:queue:uploads
```

The deploy command printed by plan identifies the queue by its instance hash. Deploy asks for approval to delete the messages. Removing the queue from code and deploying or running `notation destroy --live` also requires approval. Deleting only a consumer or a set of tags leaves the queue and its messages intact.

Cloudflare refuses to delete a queue when any of these references exist:

- A Worker has a producer binding to the queue.
- Another queue uses the queue as its dead-letter queue.
- An R2 bucket has event notification rules pointing to the queue outside the same deployment.

## Reference

### Queue

`notation.cloudflare.queue(options: QueueOptions) -> Queue` declares `cloudflare/queues/Queue`, derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and returns the queue handle.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, 1 to 64 bytes |
| `name` | Required mutable queue name, unique in the account across jurisdictions |
| `jurisdiction` | Optional immutable `QueueJurisdiction` for data residency |
| `delivery_delay` | Optional delay in seconds before consumers receive new messages |
| `delivery_paused` | Optional flag stopping delivery to consumers |
| `message_retention_period` | Optional lifetime in seconds before messages expire |

`name` must be 1 to 63 lowercase ASCII letters, digits, or internal hyphens. `QueueJurisdiction` accepts `.Eu`, `.Us`, or `.Fedramp`. `delivery_delay` accepts `0` to `86,400` and defaults to `0`; producers can override it per message. `delivery_paused` defaults to `false`. `message_retention_period` accepts `60` to `1,209,600` (14 days); Cloudflare defaults to `345,600` (4 days) on Workers Paid and `86,400` (1 day) on Workers Free.

Deploy never adopts an existing queue with the same name. If a previous deploy stopped partway while creating the queue, inspect the queue and its messages in Cloudflare before deleting it and retrying (see [Recovery](../../core/recovery.md)).

`notation plan --live` detects missing queues and drift in `name`, `delivery_delay`, and `delivery_paused`. Plan checks `message_retention_period` only when your code sets it, and does not compare `jurisdiction`.

### QueueConsumer

`jobs.consumer(id, options)` declares `cloudflare/queues/QueueConsumer` and returns the `ConsumerId` output. For a queue managed elsewhere, use `notation.cloudflare.queue_consumer(id, queue_id, options)` with the 32 lowercase hexadecimal digits of its ID.

| Option | Values and defaults |
| :--- | :--- |
| `target` | Required. Use `.Worker(api.script_name())`, `.Script("external-worker")`, or `.HttpPull` |
| `dead_letter_queue` | Optional `.Some(.Queue(failed))` or `.Some(.Name("existing-queue"))` |
| `batch_size` | 1 to 100 messages, default 10 |
| `max_retries` | 0 to 100 retries, default 3 |
| `retry_delay` | 0 to 86,400 seconds, default 0 |
| `max_concurrency` | Workers only. 1 to 250 concurrent calls, automatic by default |
| `max_wait_time_ms` | Workers only. 0 to 60,000 milliseconds to fill a batch, default 5,000 |
| `visibility_timeout_ms` | HTTP pull only. 0 to 43,200,000 milliseconds before another client can receive a pulled message, default 30,000 |

Wrap optional numbers in `.Some(...)`. Deploy removes a managed consumer before deleting its Worker or source queue. Removing a dead-letter queue from your app also requires removing its reference from the consumer.

### QueueTags

`jobs.tags(id, tags)` declares `cloudflare/queues/QueueTags`. For a queue managed elsewhere, use `notation.cloudflare.queue_tags(id, queue_id, tags)` with its 32-digit lowercase hexadecimal ID.

### Permissions

| Resource | Permission |
| :--- | :--- |
| `Queue`, `QueueConsumer` | Queues: Edit |
| `QueueTags` | Tag: Write |
