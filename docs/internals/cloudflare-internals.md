# Cloudflare Internals

`@notation/cloudflare` manages Cloudflare resources over Cloudflare's REST v4 API (`https://api.cloudflare.com/client/v4`). It handles eventual consistency, gradual rollouts, Durable Object namespace transfers, and rate limits.

## API client

Every Cloudflare service resource calls a generated client from `@notation/blueprints-cloudflare/*`, which `packages/cloudflare/src/api/<service>.ts` configures. Only `findScriptNamespace` (`packages/cloudflare/src/api/durable-objects.ts`) still calls the legacy `cloudflare()` fetch wrapper in `packages/cloudflare/src/api/client.ts`, which also exports the shared `apiToken()`, `accountId()`, and `isRateLimited()` helpers.

### Blueprints clients

Each service module constructs its Blueprints client once with Notation's token function, for example:

```ts [packages/cloudflare/src/api/r2.ts]
export const r2 = new R2({ token: apiToken });
```

The client calls `apiToken()` before each call, so a call without `CLOUDFLARE_API_TOKEN` fails with Notation's message. Each method returns the `result` of Cloudflare's answer, such as the bucket that `r2.getBucket(...)` returns, while paginated methods such as `r2.listBuckets(...)` return `{ result, result_info }` with the next page cursor.

The generated client waits and retries after a `429`, for `Retry-After` or 5 seconds, up to 5 tries. When a call fails, the client throws one of these errors:

| Error                                                                                                                             | When                                                                                                             |
| :-------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| `CloudflareError`, or its subclass for the kind of the blueprint error that the answer matched, such as `CloudflareNotFoundError` | Cloudflare answered with an error                                                                                |
| `CloudflareNetworkError`                                                                                                          | The request failed before Cloudflare answered                                                                    |
| `CloudflareTimeoutError`, a `CloudflareNetworkError`                                                                              | The request had no answer after 120 seconds                                                                      |
| `CloudflareCancelledError`                                                                                                        | The caller's signal stopped the call. Notation passes no signal, because an operation gets no signal from deploy |

The message of each error is Cloudflare's message. The error's `metadata` carries the details of the call (`provider`, `call`, `method`, `path`, `status`, and `code`, omitting `status` and `code` when no answer arrived). When an operation fails, the reconciler reads those details with `errorMetadata` from `@notation/blueprints-core` and prints them below the message:

```
✗ read uploads cloudflare/r2/R2Bucket
    CloudflarePermissionError: Authentication error
    Cloudflare GET /accounts/abc/r2/buckets/uploads (status 403, code 10000)
```

`errorMetadata` also reads details from an error in the `cause` chain, and from a copy of the error's own enumerable properties, such as an error recorded by a durable step.

Each resource operation calls its Blueprints client and handles service-specific errors in its own `try`/`catch` by matching the error against the call's blueprint entries:

```ts [packages/cloudflare/src/resources/r2/r2-bucket.ts]
try {
  await r2.deleteBucket(bucketRequest(key));
} catch (error) {
  const known = matchError(error, r2.deleteBucket);
  if (known?.kind === "not found") return;
  throw mapToStandardError(error, { known });
}
```

An operation that makes several calls in one `try` passes them as a list, such as `matchError(error, [r2.getBucketLifecycle, r2.putBucketLifecycle])`, which returns the blueprint error of whichever call threw. A create runs its pre-write checks in a separate `try` whose `catch` ends with `throw mapToStandardError(error)`, so a check failure never counts as an unknown create outcome.

The `catch` then throws what one of the mappers in `packages/cloudflare/src/api/errors.ts` returns. The mappers delegate to `@notation/resource`:

- `mapToStandardError` returns a throttled `ResourceOperationPendingError` for a rate limit (HTTP `429`, or any status with code `971` / `THROTTLED` or a matching throttle message via `errorsOf` and `isRateLimited`) with a 5-second retry delay and Cloudflare's message. It returns `ResourceOperationPendingError` for a `retry` error, and returns every other error unchanged.
- `mapToStandardCreateError`, for the call that creates a resource or publishes a stateless upload, returns `ResourceCreationUnknownError` when the write may have taken effect. When the blueprint entry sets `callMayHaveApplied`, the mapper uses that value. Otherwise the outcome is unknown when `errorMetadata` has `status >= 500` or `status === undefined` (as after a `CloudflareNetworkError` or `CloudflareCancelledError`) and the blueprint has no entry or its entry has kind `retry` or `unknown`. A `CloudflareInvalidInputError` or `CloudflarePermissionError` never counts as unknown because the client throws it without a status before sending the request. It returns `ResourceAlreadyExistsError` for an `already exists` error, and otherwise delegates to `mapToStandardError`. The rate-limit check runs first because Cloudflare refuses a rate-limited request before executing it.
- `mapToCreatedError`, for a call a create makes after the resource exists (such as post-write confirmation reads), returns `ResourceCreationUnknownError` so deploy reads the resource and updates it to match config.

The mappers apply only to Blueprints client errors. Errors from the legacy `cloudflare()` wrapper never match a blueprint error and are not treated as unknown creates by `mapToStandardCreateError`.

### Legacy fetch wrapper (`client.ts`)

`cloudflare()` (`packages/cloudflare/src/api/client.ts`), used by `findScriptNamespace`, stateful KV creates and R2 writes that depend on a previous read, enforces `REQUEST_TIMEOUT_MS = 120_000` via `AbortSignal.timeout`, decodes bodies with `new TextDecoder("utf-8", { ignoreBOM: true })`, converts timeouts and network failures into `CloudflareApiNetworkError`, and translates HTTP `429` or `isRateLimited(errors)` responses into throttled `ResourceOperationPendingError` (parsing `Retry-After` or defaulting to `5_000` ms).

### Account key tracking

Every resource that belongs to an account declares `AccountId` as an `immutable: true`, `secondaryKey: true` parameter derived from `process.env.CLOUDFLARE_ACCOUNT_ID` via `accountId()`. A resource that belongs to a zone, such as `DNSRecord`, has the zone's ID in its key instead.

Storing `AccountId` in state ensures updates and deletes target the owning account. The `rejectReplace` guards of resources whose loss would matter, such as `WorkerScript` and `D1Database`, block accidental account moves.

## Workers

### Declaration marks

`$worker` (`packages/cloudflare/src/workers/worker.ts`) carries `@declaration shared: id, bindings; runtime: entrypoint; entryOption: entrypoint; keys: bindings; entry: default; platform: workerd; outputs: url, scriptName`. `worker()` and `addBindings()` carry `@resource` and throw at runtime. In `packages/cloudflare/src/workers/runtime.ts`, `$worker` defines non-enumerable `url` and `scriptName` getters that throw if Worker code reads them directly (see [Transforms](./transforms.md)).

### Entry export inspection

For `worker()` declarations with `code.type === "file"`, `readEntryExports(file, source, "workerd")` (`packages/build/src/exports.ts`) parses the prebuilt file statically. It extracts exported value names (`names`, `stars`) and rejects exports incompatible with `workerd`. Bundle inputs read precomputed `code.exports` instead.

### Worker versions and secrets

`WorkerScript` (`packages/cloudflare/src/resources/workers/worker-script.ts`) calls the Blueprints `Workers` client (`packages/cloudflare/src/api/workers.ts`) and follows the blueprints `cloudflare/workers/worker`, `cloudflare/workers/version` and `cloudflare/workers/deployment`. `create` calls `createWorker` with the settings (`logpush`, `observability` and `tail_consumers`), then `createVersion` with `deploy=true`, which uploads the main module as `content_base64` and deploys the version to all traffic. An `already exists` answer from `createWorker` fails the create with a plain error, so deploy never takes over a Worker that it did not create. `update` calls `editWorker` with the settings first, so a refused setting leaves the code as it was, then deploys a new version. `read` combines `getWorker` with the version that the latest deployment serves (`listDeployments`, then `getVersion`).

A version holds every binding of the Worker, so a binding that it leaves out, a secret too, is gone from it. `WorkerScript` handles secrets as follows:

| Phase   | Behaviour                                                                                                                                                                                                            |
| :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Create  | The version sends every `Secrets` entry as a `secret_text` binding                                                                                                                                                  |
| Update  | The version sends a `secret_text` binding for each secret whose credential has a new version, and an `inherit` binding with the deployed version's `version_id` for each other secret that the deployed version has |
| Removal | A secret absent from `Secrets` is left out of the version, which removes it                                                                                                                                         |
| Read    | `Secrets` holds only the entries whose name is a `secret_text` binding of the deployed version                                                                                                                      |

During updates, the reconciler passes `undefined` for unchanged credential versions. A secret without a value that the deployed version lacks is left out of the version, so Cloudflare never refuses the `inherit` binding, and the next read shows it as drift.

### Placeholder versions

Service bindings (`{ type: "service", name, service: bound.script.outputRef("ScriptName") }`) and `OutputRef`/`Derived` `plain_text` bindings (including a Worker's own `url` or mutual `url` bindings) attach via `script.contribute({ Bindings: [...] })` rather than direct `config`. Tail consumers attach the same way, via `script.contribute({ TailConsumers: [{ service: bound.script.outputRef("ScriptName") }] })`.

Because `WorkerScript.Bindings` is optional and mutable, the cycle breaker ([Planner](./planner.md), [Durable Execution](./durable-execution.md)) resolves mutual binding cycles in three steps. It deploys one Worker first as a placeholder without peer-dependent `Bindings`, deploys the peer, and finally updates the placeholder with the resolved `ScriptName` or `Url`.

### Eventual consistency

After a create or an update deploys a version, `WorkerScript` waits until `listDeployments` lists that version as the latest deployment, and its read calls `getVersion` again while it answers `10071`. The blueprints record both lags: up to 2.2 seconds for `getVersion` and 2.1 seconds for `listDeployments`. After a create, the wait also goes on while `getWorker` or `listDeployments` answers `10007`. The blueprints don't record this lag of a new Worker: the wait is based on notation's soak tests, which saw `getWorker` answer `10007` for up to 8.8 seconds and the list of deployments lag for up to 14.3 seconds. A `10007` about a Worker that the deploy didn't create isn't waited for. After an update, the wait also goes on while `listDeployments` fails in any other way. Each wait ends 20 seconds after the first lagging read, with waits of 1, 2, 4 and then 8 seconds between tries.

Both `WorkerScript` and `WorkerSubdomain` set `readLagsCreate: true`. A Worker with no deployment, such as one whose first version Cloudflare refused, reads as existing without compatibility settings, so the next deploy updates it.

`getWorker` may also return the old settings for a few seconds after an update. The blueprint allows 4 seconds, so `WorkerSubdomain` sets `readLag` to `4`, and `WorkerScript` does so for `Observability`, `Logpush` and `TailConsumers`. Its other params come from the deployed version, which the update waits for.

`WorkerSubdomain` (`packages/cloudflare/src/resources/workers/worker-subdomain.ts`) sets the Worker's `subdomain` with `editWorker`: `{ enabled: true, previews_enabled: params.PreviewsEnabled ?? true }` on `create` and `update`, and `{ enabled: false }` on `delete`, which leaves preview URLs as they are. Its `read` checks `subdomain.enabled` via `getWorker`, builds `Url` from `getAccountSubdomain`, and includes `PreviewsEnabled: route.previews_enabled` when `params?.PreviewsEnabled !== undefined`.

### Dependent deletion

`WorkerScript` sets `deleteTakesDependents: true`. When `deleteWorker` fails with a `refused` error (`10142`, `10064` or `100109`), `deleteReferencedScript` reads the references with `getScriptReferences` and `listTailProducers`. It verifies that no external Worker or Pages project references the script outside `deletion.dependents`, then retries `deleteWorker` with `force: true`.

Cloudflare also answers `10064` for a Worker that consumes a queue, and `force` doesn't get past that. The references don't list the queue, so `WorkerScript` throws Cloudflare's error, which says to remove the consumer first. A `QueueConsumer` in the deployment is deleted before its Worker.

### Gradual rollouts

Both stateful `WorkerScript.update` and stateless `observeWorkerVersion` call `latestDeployment` and `versionForUpdate` (`packages/cloudflare/src/resources/workers/worker-script.shared.ts`). `versionForUpdate` requires a single serving version at `100%` traffic. It aborts on a gradual rollout (two or more versions with `percentage > 0`) because creating a version with `deploy=true` takes 100% of traffic and ends the rollout, and it also aborts on an incomplete traffic allocation (a single version under `100%` or no positive-percentage versions on a deployment). During stateful reads of a Worker already in a rollout, `read` selects the version serving the highest traffic share.

`WORKER_NAME_MAX_LENGTH = 54` (`workerNameRule` in `packages/cloudflare/src/id.ts`) reserves space for Cloudflare's 8-character preview prefix and hyphen inside a 63-character DNS label.

## Durable Objects

### Namespace stubs

`$durableObject` (`packages/cloudflare/src/workers/durable-object.ts`) carries `@declaration shared: id; runtime: class`. In runtime bundles (`packages/cloudflare/src/workers/runtime.ts`), it returns `{ id: config.id }`. In infra builds, `@notation/build` replaces the stripped class reference with a stub function preserving `.name`, so `$durableObject` reads `(config.class as { name?: unknown })?.name`.

### Namespace bindings

`resolveBindings` and `hostOf` (`packages/cloudflare/src/workers/worker.ts`) assign namespace ownership to the single Worker that both binds the `$durableObject` and exports `className`. The host receives `{ type: "durable_object_namespace", name, class_name }` without `script_name`, while all other binding Workers receive `script_name: scriptOf(host).outputRef("ScriptName")`.

`durableObjectExports` (`packages/cloudflare/src/resources/workers/worker-script.ts`) generates the version's `exports` map:

| State               | Export entry                                               |
| :------------------ | :--------------------------------------------------------- |
| Active hosted class | `{ type: "durable-object", storage: "sqlite" }`            |
| Renamed class       | `{ type: "durable-object", state: "renamed", renamed_to }` |
| Deleted class       | `{ type: "durable-object", state: "deleted" }`             |
| Transferred out     | Omitted when listed in `BoundDurableObjects`               |

A class is marked renamed when its `id` stays the same under a new `className`. Transferred-out classes are omitted because the destination host's deploy already transferred them.

`rejectNamespaceLoss` (`rejectChange`) blocks unsafe namespace changes:

| Change             | Rejection rule                                                         |
| :----------------- | :--------------------------------------------------------------------- |
| Protected deletion | Blocks deleting any protected namespace                                |
| Identity changes   | Blocks changing `id` or reusing a previously hosted `className`        |
| Combined mutations | Blocks combining a host transfer with a rename or delete in one deploy |

Namespace protection (`protect`) defaults to `true` and is tracked via `UnprotectedDurableObjects`.

### Namespace transfer sequence

A transfer runs when a Worker hosts a namespace (`DurableObjectNamespaces`) previously hosted by another Worker in state (`DurableObjectTransferSources`). Before transferring, `findTransfers` runs three checks:

| Check              | Requirement                                                        |
| :----------------- | :----------------------------------------------------------------- |
| Destination exists | Destination Worker already exists                                  |
| Source recorded    | Source Worker has a state record matching `workerNames(binder.id)` |
| SQLite storage     | Every namespace on the source Worker has `use_sqlite === true`     |

Checking the source state record prevents silent data loss, and `listAccountNamespaces` calls `listDurableObjectNamespaces` (`per_page=1000`, up to `100` pages, until a page is empty) to verify SQLite storage.

`transferNamespaces` then executes Cloudflare's three-step transfer:

1. **Expecting version** – Deploys a version of the destination Worker with `{ type: "durable-object", storage: "sqlite", state: "expecting-transfer", transfer_from }` in `exports`. It filters out self-bindings (`script_name === undefined`) to incoming classes so Cloudflare does not reject bindings to unarrived namespaces.
2. **Source patch** – Calls `editScriptSettings` (`PATCH .../settings` FormData `settings`) on each source Worker, which deploys a version of it without its code. Moved classes get `{ type: "durable-object", state: "transferred", transferred_to }`, while remaining classes keep `{ type: "durable-object", storage: "sqlite" }`.
3. **Final version** – Deploys a version of the destination Worker with all `bindings` restored and `{ type: "durable-object", storage: "sqlite" }` in `exports`.

## KV

### Key replacement

`KVValue` (`packages/cloudflare/src/resources/kv/kv-value.ts`) and `KVJsonValue` (`packages/cloudflare/src/resources/kv/kv-json-value.ts`) share `kvResourceMeta` (`packages/cloudflare/src/resources/kv/kv-operations.ts`). It sets `replaceCreatesFirst: true` so changing `Key`, `NamespaceId`, or `AccountId` writes the new key before deleting the old one.

### Write confirmation polling

`kvOperations` (`packages/cloudflare/src/resources/kv/kv-operations.ts`) uses the Blueprints `KV` client (`packages/cloudflare/src/api/kv.ts`) to coordinate eventual consistency across `create` and `update`:

| Phase | Behaviour |
| :--- | :--- |
| Pre-write check | Calls `keyExists` via paginated `kv.listKeys` on `create` when `!context?.Written` |
| Write | Sends raw UTF-8 bytes via `kv.putValue` so `\n` and `\r\n` are preserved verbatim |
| Propagation retry | Translates `10013` into `ResourceOperationPendingError` with `retryAfterMs: 2_000` |
| Read-after-write polling | Calls `kv.getValue` and decodes with `ignoreBOM: true` until `stored === text` |

The pre-write check uses `kv.listKeys` instead of `kv.getValue` because Cloudflare's key list reflects writes and deletes immediately, whereas a value read that misses a key is cached for up to ~60 seconds and would hide the subsequent write from `confirmWrite`. On `create`, `putValue` errors map through `mapToStandardCreateError` and `confirmWrite` errors map through `mapToCreatedError`; on `update`, both map through `mapToStandardError`. Both `NamespaceNotFound` (`10013`, observed for up to ~21 seconds on newly created namespaces) and `confirmWrite` set `retryAfterMs: WRITE_CHECK_INTERVAL_MS` (`2_000` ms, spanning ~60 seconds across the engine's 30-attempt default) and preserve `callbackContext: { Written: true }` once `putValue` succeeds so retries skip the write.

### JSON validation

`jsonSchema()` (`packages/cloudflare/src/json.ts`) validates synchronously against strict JSON rules. It rejects non-finite numbers (`NaN`, `Infinity`), `undefined` at any depth, non-plain objects, sparse arrays, arrays with extra keys, `__proto__` keys, and UTF-8 payloads over `25 * 1024 * 1024` bytes as serialised by `sortedJson.encode`.

`KVJsonValue` encodes and decodes with `sortedJson.encode` and `sortedJson.decode`. If `read` encounters corrupt or non-JSON text in KV, `jsonEncoding.decode` returns the raw text (if valid as a JSON string) or `<N characters that are not a valid JSON value>`. This lets `plan` detect drift and repair the key instead of failing schema validation. Because `Value` is a non-hidden `param` returned on `read`, KV values are stored in both `params` and `outputs` in state.

### Namespace protection

`KVNamespace` (`packages/cloudflare/src/resources/kv/kv-namespace.ts`) resolves namespaces by title through `findByTitle`, which paginates `kv.listNamespaces` (`per_page: 1000`, `order: "id"`, `direction: "asc"`). `findByTitle` scans every page rather than stopping at the first match and throws `Ambiguous title: <title>` if more than one namespace shares `Title`. `create` checks `findByTitle` first (mapped via `mapToStandardError`) and converts `already exists` (`10014`) from `kv.createNamespace` and `kv.updateNamespace` into a plain `Error`. The class has no `find`, because deploy calls `find` before every create and takes over what it returns, and a later destroy would delete a namespace that deploy didn't create. When the outcome of the create call is unknown, `create` looks for the title up to 5 times, a second apart, and treats a match as the namespace that it made. If it finds none, or if the process stops before deploy saves the ID, a namespace that Cloudflare created has no record. The next deploy then fails, `destroy` doesn't delete the namespace, and it has to be deleted by hand. `read` omits `Jurisdiction` so immutable field differences never trigger replacement, and `rejectChange` uses `refuseReplace(...)`.

## Queues

`Queue` (`packages/cloudflare/src/resources/queues/queue.ts`) handles an existing name as `KVNamespace` handles an existing title. `create` calls `listQueues` with the name first and fails when the account has a queue with it. The class has no `find`, so deploy never takes over a queue that it didn't create. When the outcome of the create call is unknown, `create` looks for the name again with `findCreated` (`packages/cloudflare/src/resources/find-created.ts`), which `KVNamespace` also uses. Cloudflare can answer the read straight after a create that the queue doesn't exist, so the class sets `readLagsCreate`.

`update` sends the whole config with the PUT (`replaceQueue`). The PUT sets each setting that the request leaves out to Cloudflare's default, and the PATCH keeps it. With the PATCH, a setting that is removed from the code would stay in effect. `MessageRetentionPeriod` has no `default` in the schema, because Cloudflare's default depends on the account's plan. So deploy doesn't notice a retention period that changes outside notation when the code doesn't set one.

Cloudflare answers the error `11009` (the name is taken) to a create, and to an update that takes the name of another queue. `create` and `update` both turn it into a plain error.

`read` leaves out `Jurisdiction`, so that drift never replaces the queue. `R2EventNotification` lists `Queue.type` in `blocksDeleteOf`, because Cloudflare refuses to delete a queue that a bucket has rules for.

### Consumers

`QueueConsumer` (`packages/cloudflare/src/resources/queues/queue-consumer.ts`) follows `Queue` for a consumer that exists. A queue has at most one, so Cloudflare refuses the create of another with the error `11004`, which `create` turns into a plain error. The class has no `find`. When the outcome of the create call is unknown, `create` looks for the consumer with `findCreated`. It accepts only a single consumer that has the requested type and, for a Worker, the requested script, and that `listQueueConsumers` didn't return just before the call.

`Type` and `ScriptName` are immutable. Cloudflare refuses a PUT with another type. It answers a PUT with another Worker as if it had changed the Worker, but keeps the old one, so an update would report a false success. A replace doesn't delete the queue, so the class has no `rejectChange`, and `read` returns both params.

`update` sends the whole config with the PUT, which resets each setting that it leaves out and removes the dead-letter queue. `DeadLetterQueue` and `MaxConcurrency` have the default `null`, and `read` returns `null` when Cloudflare leaves them out. So deploy also removes a dead-letter queue or a limit that was added outside notation. `read` leaves out the params of the other type. Cloudflare returns `max_wait_time_ms` for an HTTP pull consumer too, but refuses a PUT that sets it.

`deriveParams` refuses the params of the other type. It checks whether the config has `ScriptName`, and doesn't read it. When the Worker is new, reading the name would make every derived param unknown at plan.

`blocksDeleteOf` lists `Queue.type` and `WorkerScript.type`. Cloudflare deletes a consumer with its queue. It refuses to delete a queue that is the dead-letter queue of a consumer (`11005`), and a Worker that has a consumer (`10064`).

For a while after a write, Cloudflare's reads can show the state before it, also after a read has shown the new state. It is usually under a second, but tests have seen it 23 seconds after a write. The class handles this in three places:

- **Create:** The read after the create can miss the consumer, so the class sets `readLagsCreate`.
- **Update:** A read can return the old settings, so the class sets `readLag` to `30`.
- **Delete:** The list can still have the deleted consumer when a replace creates the new one. So `create` doesn't fail when the list has a consumer. It sends the POST, which Cloudflare accepts right after a delete.

Cloudflare can also answer that a new queue doesn't exist (`11000`) for several seconds after it creates the queue. A deploy often creates the consumer right after its queue, so `create` throws a `ResourceOperationPendingError` for this error (`missingQueueError` in `packages/cloudflare/src/resources/queues/missing-queue.ts`), and deploy tries again every 2 seconds. When the queue really doesn't exist, deploy gives up after about a minute.

`delete` succeeds when the consumer is gone (`11006`) and when its queue is (`11000`).

### Event subscriptions

`QueuesEventSubscription` (`packages/cloudflare/src/resources/queues/queues-event-subscription.ts`) follows `QueueConsumer` for a subscription that exists. Cloudflare refuses a second subscription for the same workflow, or for the builds of the same Worker, with the status `405` and no error code. `create` turns it into a plain error, and the class has no `find`. When the outcome of the create call is unknown, `create` looks for the subscription with `findCreated`. It accepts only one that has the requested queue, name and source, and that `listEventSubscriptions` didn't return just before the call.

When two creates for the same source arrive at the same moment, Cloudflare can answer one of them with a `500` instead of the `405`. That `create` could then find the other one's subscription and record it. So creates for the same source run in a queue (`inChangeQueue`), and the second one gets the `405`.

`Source` is immutable, because the request of Cloudflare's PATCH has no field for it. `read` leaves the source out, because Cloudflare returns it with a `name` that the config doesn't have.

The PATCH keeps each field that the request leaves out, so `update` sends all of them. When the config doesn't set `Enabled`, it sends `true`.

Cloudflare answers `11000` when the queue doesn't exist. `create` and `update` handle `11000` as `QueueConsumer` does, as a precaution. In 48 tries, Cloudflare found a new queue at once.

`blocksDeleteOf` lists `Workflow.type` and `WorkerScript.type`. Cloudflare keeps the subscription of a deleted workflow, and it also blocks a new subscription for a workflow that is created again with the name. No test shows whether the old subscription gets the events of the new workflow. The list doesn't have `Queue.type`, because `update` can move a subscription from a deleted queue to the new one.

### Tags of a queue

`QueueTags` (`packages/cloudflare/src/resources/queues/queue-tags.ts`) manages all tags of a queue through the same API as [`R2BucketTags`](#tags), and both validate `Tags` with `tagsSchema` (`packages/cloudflare/src/resources/tags.ts`). `create` checks for tags in the same way and sends the ETag of the check with the PUT. Cloudflare can still accept two PUTs with the same ETag when they arrive at the same moment, so the check and the PUT run in `inChangeQueue`.

Tags belong to the queue's ID, so a queue that is created again with the same name has no tags. Cloudflare keeps the tags of a deleted queue under its old ID. The class therefore lists `Queue.type` in `blocksDeleteOf`, and deploy deletes the tags before the queue.

## D1

`D1Database` (`packages/cloudflare/src/resources/d1/d1-database.ts`) handles an existing name as `KVNamespace` handles an existing title. `create` looks for the name first and fails when the account has a database with it, the class has no `find`, and `create` looks for the name again with `findCreated` when the outcome of its call is unknown.

`findByName` calls `getDatabase` with the name, because the path of that call takes an ID or a name. Cloudflare looks for an ID first, so a name that has the form of an ID can return another database. `findByName` therefore compares the name of the database that it gets.

`read` returns only the key and the replication mode. The name and the jurisdiction are immutable, so drift in either would replace the database and delete its data. The name can drift, because Cloudflare can restore a deleted database with the same ID and a new name. `PrimaryLocationHint` is `hidden`, as `LocationHint` of `R2Bucket` is, because no read returns it.

### Tags of a database

`D1DatabaseTags` (`packages/cloudflare/src/resources/d1/d1-database-tags.ts`) manages all tags of a database in the same way as [`QueueTags`](#tags-of-a-queue) does for a queue. `create` checks for tags and sends the ETag of the check with the PUT. Cloudflare can still accept two PUTs with the same ETag when they arrive at the same moment, so the check and the PUT run in `inChangeQueue`. `blocksDeleteOf` lists `D1Database.type`, because Cloudflare keeps the tags of a deleted database under its ID.

The API also accepts the ID in upper case or the database's name, but keeps those tags apart from the tags of the ID. `DatabaseId` therefore accepts only a UUID in lower case, as `D1Database` returns it.

## R2

### Request headers

Every R2 request sends `"cf-r2-jurisdiction": jurisdiction` (`"default" | "eu" | "us" | "fedramp" | "fedramp-high"`). `R2Bucket.update` calls `updateBucket`, which sets `StorageClass` (`"Standard" | "InfrequentAccess"`) via `PATCH` with the `"cf-r2-storage-class"` header.

### Location hint handling

`LocationHint` (`packages/cloudflare/src/resources/r2/r2-bucket.ts`) is marked `hidden: true` and omitted from `R2Bucket.read` because Cloudflare treats it as a creation hint and may place the bucket elsewhere. `R2Bucket.create` checks `getBucket` first. It accepts each region in either case and `auto` in lowercase, as Cloudflare does, and sends a region in uppercase, as the client types it. `delete` ignores a `not found` error and explains the `10008` error of a bucket that is not empty and the `10034` error of a bucket that has event notification rules. `rejectChange` uses `refuseReplace`.

### CORS policy

`R2CorsPolicy` (`packages/cloudflare/src/resources/r2/r2-cors-policy.ts`) manages the whole policy of a bucket. The PUT replaces a policy that exists, so `create` calls `getBucketCors` first and fails unless it answers `10059`, which means that the bucket has no policy. The check and the PUT run in `inBucketQueue`, so the second of two policies for one bucket fails too. The validator of `Rules` refuses what a read would return in another form, such as a repeated origin, and origins that Cloudflare stores but never matches.

### Lock rules

`R2BucketLockConfiguration` (`packages/cloudflare/src/resources/r2/r2-bucket-lock-configuration.ts`) manages all lock rules of a bucket. A bucket without rules answers `getBucketLock` with an empty list, so `create` fails when the list has a rule, and `read` throws `ResourceNotFoundError` when it has none. The check and the PUT run in `inBucketQueue`.

Cloudflare returns the rules ordered by ID. It compares IDs by UTF-16 code unit for buckets in `WEUR` and `ENAM`, and by UTF-8 byte in the other locations. `deriveParams` and `read` both order the rules by `Id` with JavaScript's `<`, so the order never counts as a change. `deriveParams` also converts each date to UTC with milliseconds, as Cloudflare returns it. The validator of `Rules` refuses two rules with the same ID, because outside `WEUR` and `ENAM` Cloudflare answers the PUT with 200 but stores only the last of them.

### Local uploads

`R2LocalUploads` (`packages/cloudflare/src/resources/r2/r2-local-uploads.ts`) exists while a bucket's local uploads are on. No call deletes the setting, so `delete` sends a PUT of `enabled: false`, and `read` throws `ResourceNotFoundError` when the setting is off. The PUT also succeeds when the setting is already on, so `create` calls `getLocalUploads` first and fails when it is. The check and the PUT run in `inBucketQueue`. `deriveParams` checks the jurisdiction in the bucket's config, because the output of a new bucket isn't known at plan.

### Tags

`R2BucketTags` (`packages/cloudflare/src/resources/r2/r2-bucket-tags.ts`) manages all tags of a bucket through Cloudflare's Resource Tagging API, which stores them apart from the bucket. The calls name the bucket without its jurisdiction and reach only a bucket in the `default` one, so `deriveParams` refuses any other, as `R2LocalUploads` does. A bucket without tags, and a name without a bucket, answer `getBucketTags` with an empty record, so `read` throws `ResourceNotFoundError` when there are no tags.

The PUT replaces tags that exist, so `create` calls `getBucketTags` first and fails when the bucket has tags. It sends the ETag of that answer as `If-Match`, so Cloudflare refuses the PUT with `1019` when the tags changed in between. Cloudflare can still accept two PUTs with the same ETag when they arrive at the same moment, so the check and the PUT also run in `inBucketQueue`.

Cloudflare keeps the tags of a deleted bucket, and a new bucket with the name gets them. `blocksDeleteOf` makes deploy delete the tags before the bucket.

### Event notifications

`R2EventNotification` (`packages/cloudflare/src/resources/r2/r2-event-notification.ts`) manages all rules of a bucket for one queue. The PUT adds its rules to the rules that exist, so `create` calls `getEventNotificationRules` first and fails when the queue has rules for the bucket. `read` throws `ResourceNotFoundError` when it has none.

Cloudflare can't change a rule, and refuses a new rule that overlaps an old one for the same queue. So `update` compares the stored rules with the config, deletes the rules that the config doesn't have by their `ruleId`, and then adds the missing ones. The validator of `Rules` refuses rules that overlap each other, because Cloudflare would refuse them only after `update` has deleted the old rules. For the same reason, `update` reads the rules of all queues with `listEventNotificationRules`, and fails before the delete when the bucket would have more than 100.

`create`, `update` and `delete` run in `inBucketQueue`. When two PUTs for the same Cloudflare queue arrive at the same time, Cloudflare can fail one of them with `11010`. A PUT that overlaps with a DELETE of the queue's only rule can fail with `11014`. Such a PUT adds nothing, so `create` and `update` throw `ResourceOperationPendingError` for both, and the next attempt reads the rules again. This covers writes from outside the process, which `inBucketQueue` can't order. Writes for different Cloudflare queues of a bucket also wait for each other, as a precaution.

Cloudflare returns the rules and their actions in the order in which they were added, and returns a missing prefix or suffix as an empty string. `deriveParams` and `read` both order them and leave out empty values, so neither counts as a change. `deriveParams` also writes `QueueId` in lower case without hyphens.

### Public access

`R2PublicAccess` (`packages/cloudflare/src/resources/r2/r2-public-access.ts`) exists while a bucket's `r2.dev` domain is on. For some seconds after a PUT, `getManagedDomain` can return the previous `enabled`. The read after the create can therefore show the domain off, so the class sets `readLagsCreate`. Stale reads can also follow a read that showed the domain on, so after its PUT `create` waits 30 seconds, with a `ResourceOperationPendingError` that has a callback context. Otherwise the next deploy could read the domain as off and create it again. The check in `create` can also show a domain on that was just turned off, so `create` reads again for up to 40 seconds before it fails.

### Catalog

`R2Catalog` (`packages/cloudflare/src/resources/r2/r2-catalog.ts`) exists while a bucket name has a Basin Catalog. The enable call also succeeds when the catalog exists, so `create` calls `getCatalog` first and fails when there is one. The check and the call run in `inBucketQueue`. `delete` leaves out `force`, so Cloudflare refuses with `10409` while the catalog has namespaces. Cloudflare keeps the catalog of a deleted bucket, so `blocksDeleteOf` makes deploy delete the catalog before the bucket.

`deriveParams` sets `Status` to `active`, and `read` returns the catalog's status. A catalog that was disabled outside notation therefore shows as drift, and `update` enables it again. `deriveParams` also checks the jurisdiction in the bucket's config, as `R2LocalUploads` does, and refuses a `fedramp` bucket when the config has no `Token`. It can't read a credential, so it checks only whether `Token` is set.

Cloudflare returns only whether the catalog has a token. When the params have a `Token`, `read` returns it if `credential_status` is `present`, and `null` if not, so that deploy sends a token that Cloudflare lost. `update` sends the token only when the patch has it, because enable keeps a stored token. `rejectChange` refuses to remove `Token`, because no call removes a stored token.

### Worker bindings

When a Worker binds an `R2Bucket`, `r2Binding` (`packages/cloudflare/src/workers/worker.ts`) omits `jurisdiction` for `"default"` and wraps the binding in `all([jurisdiction, bucketName]).map(...)` when `Jurisdiction` is an `OutputRef` or `Derived`.

## Vectorize

Cloudflare has no call that updates an index, so `VectorizeIndex` (`packages/cloudflare/src/resources/vectorize/vectorize-index.ts`) has no `update`, and each of its params is immutable. A replace deletes the index with its vectors, so two rules keep a deploy from replacing it by accident:

- `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow. The guard is not `rejectReplace`, except for `AccountId`, because the flag can't allow a change that `rejectReplace` refuses.
- `read` returns only `AccountId` and `IndexName`. Drift in an immutable field plans a replace without calling `rejectChange`, so a `Config` or `Description` that `read` returned could delete the vectors of an index that was created again outside notation.

`create` calls `getIndex` first, as `R2Bucket.create` calls `getBucket`, so that deploy doesn't take over an existing index after a create whose outcome is unknown. If the process stops after deploy records the create and before the check, the next deploy can still take over an index that has the name.

### Metadata indexes

Cloudflare queues each create and delete of a metadata index, and answers before it applies the change. `VectorizeMetadataIndex` (`packages/cloudflare/src/resources/vectorize/vectorize-metadata-index.ts`) sends the call on the first attempt of `create` or `delete`, and then throws a `ResourceOperationPendingError` with the callback context `{ Queued: true }`. Each later attempt only calls `listMetadataIndexes`, every 30 seconds, until two attempts in a row show the change. A single attempt isn't enough, because for up to 23 seconds after a change the call returns sometimes the old list and sometimes the new one. Both operations have to wait:

- `create` has to wait, because Cloudflare drops some queued creates without an error. It keeps 10 metadata indexes for each index, and it keeps the first of several creates for the same property. `create` fails when the list has 10 others, or has the property with another type.
- `delete` has to wait, because Cloudflare refuses a create for a property whose delete is queued, and a replace sends that create next.

If deploy stops while a create is queued, the next deploy sends the create again. If Cloudflare still has the first one in its queue, it accepts the second one, and drops it later. If it has already processed the first one, it refuses the second one with `40004`, or with the quota error `40003` when the index has 10 metadata indexes. The list can still lack the metadata index at that moment, so `create` waits for it after `40004`, and after `40003` when the list had fewer than 10. A change to the code before Cloudflare has processed an interrupted change can go wrong:

- If the metadata index is removed or gets another `PropertyName` while its create is queued, Cloudflare refuses the delete with `40005`, as if there were no metadata index. `delete` then finishes, and the metadata index appears later without a record.
- If the metadata index is put back while its delete is queued, deploy still finds it and changes nothing, and Cloudflare then deletes it. The deploy after that creates it again.

A list call that fails while an operation waits doesn't fail the operation. The next attempt lists again.

`rejectChange` and `read` protect a metadata index in the same way as an index, because a new metadata index doesn't cover the vectors that are already stored. `rejectChange` allows a replace that only follows from a replace of the index, which `blocksDeleteOf` causes, because the new index is empty.

## Artifacts

Cloudflare has no call that updates a namespace, so `ArtifactsNamespace` (`packages/cloudflare/src/resources/artifacts/artifacts-namespace.ts`) has no `update`. It follows the rules of `VectorizeIndex`: `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow, `create` calls `getNamespace` first, and `read` returns only `AccountId` and `Namespace`. A namespace that was created again outside notation in another `Jurisdiction` is therefore kept, and deploy doesn't notice the difference.

Names are unique ignoring case, but `getNamespace` finds only the exact case. When `Team` exists, the check for `team` finds no namespace, and `createNamespace` then fails with `10201`. `create` turns that error into a plain error, so deploy doesn't take the namespace over.

`delete` ignores a `not found` error and explains the `10202` error of a namespace that has repositories.

### Repositories

`ArtifactsRepository` (`packages/cloudflare/src/resources/artifacts/artifacts-repository.ts`) follows the same rules, because Cloudflare has no call that updates a repository, and a replace deletes its commits. `read` returns the key and `Remote`, and leaves out `Description`, `DefaultBranch` and `ReadOnly`. `createRepository` also returns a Git token that expires after 24 hours. The resource drops that token.

A repository blocks the delete of its namespace (`blocksDeleteOf`), so a replace of the namespace replaces its repositories too. `rejectChange` refuses that replace as well, unlike the one of `VectorizeMetadataIndex`, because the repositories lose their content. The user has to name each repository in `--replace` and `--override-loss-protection`.

`getRepository` ignores case, unlike `getNamespace`, so the check at the start of `create` finds each repository that has the name. When the check finds none and `createRepository` still fails with `10201`, the name belongs to a deleted repository that Cloudflare is cleaning up. `create` then throws a `ResourceOperationPendingError` without a callback context, because the call made nothing. The next attempt, 5 seconds later, starts with the check again. The namespace doesn't have to wait for the cleanup, as Cloudflare deletes it at once.

`DefaultBranch` refuses names such as `a//b`, `a.lock` and `HEAD`. Cloudflare accepts them and points the repository's HEAD at them, but Git refuses to create such a branch.

## Flagship

`FlagshipApp` (`packages/cloudflare/src/resources/flagship/flagship-app.ts`) has no `find`, because names aren't unique, and an app with the same name can belong to something else. After a create with an unknown outcome, deploy creates the app again.

`create` doesn't look for the app that a lost create may have made. The list of apps shows a new app only after about 30 seconds, and couldn't tell it from another app with the name. `read` and `update` use the app's ID, and Cloudflare answers those calls with current data.

`read` leaves out `updated_at` and `updated_by`. Writes to the app's flags also change `updated_at`.

Cloudflare answers a delete with `409` while the latest uploaded version of a Worker binds the app. `delete` throws a `ResourceDeletionRefusedError` with Cloudflare's message, which names the Worker.

### Flags

`FlagshipFlag` (`packages/cloudflare/src/resources/flagship/flagship-flag.ts`) doesn't take over a flag that it didn't create, because that would change what live code gets. `create` reads the key first and fails when a flag has it. It also turns Cloudflare's `409` into a plain error, for a flag that something else created after the check. The key comes from the config, so after a create with an unknown outcome, deploy reads the flag at the key and records it.

A new `Key` or `AppId` replaces the flag. Both are part of the flag's identity, so the class sets `replaceCreatesFirst`, and a failed create leaves the old flag as it was. The class has no `blocksDeleteOf` for `FlagshipApp`: a replaced app has a new ID, which replaces its flags too. Cloudflare has deleted the old flags with the old app by then, and `delete` accepts its `404`. `deletes` is `false`, because Cloudflare keeps the changelog of a deleted flag.

`update` sends the whole flag with a `PUT`, because Cloudflare's `PATCH` can't change the variations and the rules. A `PUT` clears the description and the metadata when the request leaves them out.

Cloudflare rewrites or drops some values that it accepts, and each deploy would then find a difference. The schemas in `flag-schema.ts` and `deriveParams` prevent this:

- A read has `case_sensitive` in every comparison, at any depth of a group. `deriveParams` adds the default, `true`.
- Cloudflare removes whitespace around the attribute of a condition and of a rollout. The schema refuses it.
- Cloudflare drops a variation named `__proto__`. The schema refuses the name.
- Cloudflare stores three U+FFFD characters for a lone surrogate in the description. The schema refuses it.

The schema also refuses a `Key` that contains `__proto__` in any case. Cloudflare creates such a flag, but answers `403` to a read of it.

`deriveParams` also checks that `DefaultVariation` and each `serve_variation` name a variation, because the validator of a param sees only that param.

## Pages

`PagesProject` (`packages/cloudflare/src/resources/pages/pages-project.ts`) has a name that the user chooses, so `create` reads the name first and fails when the project exists. `requireCreateResult` stops deploy from taking over a project after an interrupted create.

Cloudflare merges a `PATCH` into `deployment_configs`, and keeps the variables and secrets that it leaves out. This has two results:

- `update` can send only the config's settings, without deleting a secret that was set outside deploy. It leaves out a credential that the project already has, because deploy may no longer hold its value.
- A removed setting would stay in the project, so `rejectChange` refuses to remove one. `findRemoved` compares each level of the config and names the setting.

`read` returns only the settings that the config has, because Cloudflare adds defaults. It returns the configured value for a secret, which Cloudflare reads back as an empty string. When Cloudflare builds a project on a newer image than the retired one that it is set to, `read` returns the version that it is set to.

## Pipelines

`PipelinesStream` (`packages/cloudflare/src/resources/pipelines/pipelines-stream.ts`) can be updated, but not its name, jurisdiction or schema. As with `VectorizeIndex`, a replace deletes data, so `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow, and `read` leaves out the three params.

`create` lists the streams with the name first, and fails when one exists. Cloudflare's filter matches part of a name, and names are unique ignoring case, so `create` compares the whole name in lower case. It has no `find`. After a create with an unknown outcome, it looks for the name again, and records the stream that it finds.

Cloudflare answers `500` to a create whose name a sink has, and makes no stream. It gives no reason, so `create` adds this possible cause to the message.

`HttpEnabled`, `HttpAuthentication`, `CorsOrigins` and `WorkerBindingEnabled` are separate params, so that each has its own default. `update` sends all of them in a single `PATCH`, for two reasons:

- Cloudflare replaces the whole `http` object, and refuses one without `enabled` or `authentication`. An object without `cors` removes the origins.
- When two `PATCH` calls of a stream overlap, one can fail with `500`, or the change of the first can be lost.

While HTTP is disabled, Cloudflare returns `false` for the authentication and no CORS origins, whatever it was sent. `deriveParams` refuses that config, because each deploy would find a difference and send an update.

`Schema` is a union by `type`, in `stream-schema.ts`. Its objects are strict, because Cloudflare accepts a property that it doesn't know, such as a misspelled `required`. The schema leaves out `metadata_key` and `inferred`, whose effect isn't known, and `sql_name`, which Cloudflare doesn't use to read events or to name columns. The resource has no param for the stream's `format`, because its only type is `json`, and the effect of its other properties on delivery isn't known.

`delete` turns the `1010` error of a stream that a pipeline uses into a `ResourceDeletionRefusedError`.

`PipelinesSink` (`packages/cloudflare/src/resources/pipelines/pipelines-sink.ts`) has the checking level `untested`, because Cloudflare creates sinks only on the Workers Paid plan. It looks for its name as the stream does, and `read` leaves out the params that can't change and the token.

- An `r2` sink takes S3 credentials, which `credentialsRequest` makes from an API token. The access key ID is the token's ID, and the secret is the SHA-256 of its value.
- `tokenLagError` returns a pending error when Cloudflare refuses the token, because a new token can take up to a minute to have its permissions. A refused call changes nothing, so the next attempt sends it again.
- `update` sends `null` for each setting of `RollingPolicy` that the config doesn't have, because the `PATCH` keeps a setting that it leaves out. It sends the token only when it changed.

## Workers routes

A route's pattern decides which Worker answers live traffic, so `WorkersRoute` (`packages/cloudflare/src/resources/workers-routing/workers-route.ts`) doesn't take over a route that it didn't create. `create` and `update` list the zone's routes first, and fail when another route has the pattern. Cloudflare refuses such a pattern itself, but its error doesn't give the ID of the other route. It also accepts `www.example.com/*` beside `WWW.example.com/*`, which the list check refuses. The class has no `find`, because deploy calls `find` before every create and takes over the resource that it returns. When the outcome of a create is unknown and Cloudflare made the route, the next deploy fails and names the route, and the user deletes it by hand.

The schema refuses uppercase letters in the host name of `Pattern`. Cloudflare refuses them in the zone's name, but accepts them in the part before it. A route with such a pattern got no requests when it was tested, although Cloudflare's docs say that the host name is case sensitive only in a route created before 15 October 2023.

`Script` defaults to `""`, and `read` returns `""` for a route without a Worker, so that deploy notices a Worker that was added outside notation.

Cloudflare deletes a Worker's routes with the Worker. Deploy moves a route to another Worker before its cleanup deletes the old one, so the route keeps its ID. `WorkersRoute` also declares `blocksDeleteOf: [WorkerScript.type]`. This has no effect on a replace of a Worker today, because deploy creates the new Worker before it deletes the old one.

## Workers custom domains

`WorkersCustomDomain` (`packages/cloudflare/src/resources/workers-routing/workers-custom-domain.ts`) is hand-written, because a single `PUT` both creates and updates a custom domain.

- For a host name that the same Worker already has, the `PUT` changes the existing custom domain and returns its ID. `create` therefore looks for the host name first, and fails if it is attached. There is no `find`, because deploy would take over what it returns. Another program can still attach the host name to the same Worker between the two calls.
- `update` sends `override_existing_origin`, because Cloudflare otherwise refuses to move a host name to another Worker. `create` never sends it, and neither sends `override_existing_dns_record`.
- The ID depends on the host name. If someone detaches a custom domain and attaches it to another Worker, it has the ID in state. `delete` therefore reads the custom domain, and leaves it if its Worker isn't the one in state. If an update stopped before deploy saved the new Worker, this can leave a custom domain behind until that Worker is deleted.

## DNS

Cloudflare rewrites the name and the value of a record when it stores them, and returns them in the new form. `DNSRecord` (`packages/cloudflare/src/resources/dns/dns-record.ts`) makes the same changes in `deriveParams`, with the functions in `stored-form.ts`. Otherwise a read would differ from the params, and every deploy would update the record. `deriveParams` also converts the target of HTTPS, SVCB and NAPTR records to lower case and Punycode, which Cloudflare doesn't do. `read` rounds the altitude of a `LOC` record, because Cloudflare returns 10.1 as 10.10000000000582. `deriveParams` also checks that the params fit the record's `Type`, so a param that doesn't fit fails the plan.

`DNSRecord` has no `find`, because deploy takes over whatever `find` returns, even a record that it didn't create. Instead, `create` lists the zone's records with the same name and type before the create call, and fails when one is identical. When the outcome of the create call is unknown, `create` lists them again, and treats an identical record as the one that it made. If the process stops after Cloudflare creates the record and before deploy saves its ID, the next deploy fails and says that the record exists. The record then has to be deleted by hand.

Cloudflare adds the zone's name to a name that lacks it. To keep a mistyped name from moving a live record, `create`, and an `update` that changes `RecordName`, first read the zone and check that `RecordName` ends with the zone's name.

`update` sends a `PATCH` with every param. A `PATCH` keeps what the request leaves out, so `update` sends the default of `Ttl`, `Proxied` or `Comment` when config doesn't set it. For the same reason, the `PATCH` keeps the record's tags and settings. `DNSRecord` doesn't manage these, because they need a paid plan and the test zone is on the Free plan.

## Access

Cloudflare rewrites some rules when it stores them, and adds empty members to others. `AccessPolicy` and `AccessApplicationPolicy` share the code that handles both (`packages/cloudflare/src/resources/access/access-policy.shared.ts`), so that a read doesn't differ from the params:

- `deriveParams` writes an IP address as a range, a country code in capitals and an email domain in lower case, and adds the SSH members that default to `false`.
- `read` drops each member that config can't set, such as the empty `name` of an `azureAD` rule. It keeps a rule whose kind notation doesn't know, so that deploy notices the rule and removes it.

The schema refuses an IPv4 address that is written as IPv6. Cloudflare stores `::ffff:192.0.2.1` as `::/32`, which doesn't match a visitor with that address, so in `Exclude` the rule wouldn't stop the visitor. With a prefix length, Cloudflare stores the IPv4 range, such as `192.0.2.1/32` for `::ffff:192.0.2.1/128`. The schema refuses this form too, because config can write the range as IPv4.

Cloudflare refuses some kinds of rules for some decisions, but its message doesn't name the rule. `deriveParams` checks the kinds, so the plan fails and names the rule. It doesn't read a value that plan doesn't know yet, such as the ID of a new resource. Plan would otherwise treat every derived param as unknown, `AccountId` too, and show a replace. When Cloudflare refuses a rule for another reason, the error includes the reason from the `error_chain` of the answer.

Every optional param has a default, and `read` returns the default for a field that Cloudflare leaves out. Deploy therefore notices a field that was set outside notation, such as a longer session, and clears it.

`update` sends a `PUT`, which removes what the request leaves out. `isolation_required`, `mfa_config` and `policy_resolution_account_id` need features that the test account lacks, so `AccessPolicy` doesn't manage them. `update` reads the policy first and sends these fields again, because a policy without them can protect an application less.

The class has no `find`, because names aren't unique, and a policy with the same name can belong to something else. After a create with an unknown outcome, deploy creates the policy again. The first policy has no effect, because no application uses it.

### Applications

A `PUT` of an application deletes each of its own policies that the request's `policies` leaves out. An entry with only an `id` keeps the policy, but can move it, and a `deny` policy could end up after an `allow` policy. `AccessApplication` (`packages/cloudflare/src/resources/access/access-application.ts`) therefore reads the application before each update:

- It leaves `policies` out while the linked reusable policies match `Policies`. Cloudflare then keeps the whole list.
- It refuses the update when they differ and the application has its own policies.

Between that read and the `PUT`, something else can still add a policy, which a `PUT` with `policies` then deletes. In a deploy this can't happen, because an `AccessApplicationPolicy` depends on its application.

The update also sends the settings that the class doesn't manage again, such as `mfa_config`. It refuses an application with `scim_config`, because the blueprint doesn't say whether a read returns the SCIM credentials, and a wrong value could stop or change the provisioning of users.

`Domain` and `Destinations` are two views of the same list at Cloudflare. `deriveParams` fills in the one that config leaves out. It also refuses each param that the `Type` doesn't take, because Cloudflare ignores those without an error.

Cloudflare can answer a delete with status 500 and code `10001` when it fails to delete the application's certificate authority. `delete` then tries again.

### Identity providers

`AccessIdentityProvider` (`packages/cloudflare/src/resources/access/access-identity-provider.ts`) is hand-written, because Cloudflare takes the client secret inside `config`, and the generator can't make a param of its own from it. Its Blood version is hand-written too.

- `deriveParams` refuses a `ClientSecret` in plain text. A credential is a getter in the config that it receives, so it checks the property descriptor.
- The blueprint doesn't say if a `PUT` without the secret keeps it. `update` therefore throws if the engine left the value out, unless the live provider already matches the config. That check can't be in `rejectChange`, because plan doesn't know yet if the credential gets a new version.
- When something else differs from the config, `read` returns a placeholder for the secret. The engine then takes the secret for lost, and gives its value to the update that repairs the drift.

## Gateway

`GatewayList` (`packages/cloudflare/src/resources/gateway/gateway-list.ts`) is hand-written, because the generator supports only a single read call. `read` gets the name and description from `getList`, and the items from each page of `getListItems`.

- `update` sends a `PUT`, which replaces all items. Cloudflare keeps the live items when the request has none, so the schema refuses an empty `Items`.
- The blueprint doesn't say in which order Cloudflare returns the items. `deriveParams` and `read` both sort them by value, so a new order in code isn't a change.
- The blueprint says only that Cloudflare converts internationalized hostnames to Punycode. `deriveParams` therefore refuses `DOMAIN`, `URL` and `EMAIL` items that Cloudflare might store in another form, because deploy would plan the same update each time. It doesn't check the form of other types, such as `IP`.
- The blueprint doesn't say how to clear the description. `refuseUnset` makes `rejectChange` refuse a config that no longer sets it.
- `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow, because policies use the list's ID. `read` leaves out `Type`, which can't be updated, so drift in it can't start a replace.

The class has no `find`, because a list with the same name can belong to something else.

`GatewayRule` (`packages/cloudflare/src/resources/gateway/gateway-rule.ts`) is hand-written, because its update has to read the rule first. The `PUT` removes what the request leaves out.

- `unmanagedSettings` (`packages/cloudflare/src/resources/utils/settings.ts`) finds the members of `rule_settings` that the schema doesn't have, such as `add_headers`. `update` sends them back. They can hold secrets, so `read` never returns them, and `hideSentBack` removes their text from an error of the `PUT`.
- `update` sends back the live precedence if config has none, because the blueprint doesn't say what Cloudflare does without one. `read` returns it only if config sets it.
- `Enabled` is required, because Cloudflare turns a rule off when a request leaves it out.
- `readSettings` leaves out a member that is empty or `false` if config doesn't set it. It shows any other default that Cloudflare adds as drift.
- `read` returns the expressions as Cloudflare stores them, because the blueprint doesn't describe that form.

The class has no `find`, because rules can share a name.

## Turnstile

`TurnstileWidget` (`packages/cloudflare/src/resources/turnstile/turnstile-widget.ts`) is generated from `turnstile-widget.resource.json`. It has no `find`, because widgets can share a name. After a create with an unknown outcome, deploy creates the widget again.

- `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow, because a new widget has another sitekey and secret. `read` leaves out `Region`, which can't be updated, so drift in it can't start a replace.
- `update` sends `false` or `no_clearance` for each optional param that the config leaves unset. The blueprint doesn't say whether Cloudflare keeps or clears a field that a `PUT` leaves out.
- The secret isn't an output. The generator refuses sensitive outputs, and a computed output would be saved in state.

## Web Analytics

`WebAnalyticsSite` (`packages/cloudflare/src/resources/web-analytics/web-analytics-site.ts`) is hand-written, because create has to list the sites of the account first. It has no `find`, because deploy would take over the site that it returns.

- `create` refuses a zone that already has a site. It also refuses a site tag that was in the list before the create call. The blueprint doesn't say what Cloudflare does with a second create for a zone. If Cloudflare returned the existing site, destroy would delete analytics that deploy didn't create.
- Two sites can have the same host. Cloudflare gives each of them its own site tag, so `create` doesn't look for the host.
- `read` leaves out `ZoneTag`, which can't be updated, so drift in it can't start a replace. It also leaves out `Host`, because the blueprint says that Cloudflare never returns it.
- `update` sends the host or the zone with each request, because the blueprint doesn't say whether a `PUT` keeps a field that it leaves out. For the same reason, an update can change `enabled` and `lite`, which the class doesn't manage.

## Notifications

`NotificationsWebhook` (`packages/cloudflare/src/resources/notifications/notifications-webhook.ts`) is hand-written, because the generator can't split Cloudflare's list of headers into two params.

- `Headers` and `SecretHeaders` are maps by header name, because the engine finds a changed credential by its path. A list would give an index instead of a name, and an update could then send a renamed or moved secret header without its value. A header that becomes secret also gets a new path.
- `updateHeaders` (`packages/cloudflare/src/resources/webhook-headers.ts`) reads the webhook if the engine left out a value, and throws if Cloudflare doesn't have that secret header. State can still list a header that someone removed outside notation, because deploy doesn't check for drift when the config changed.
- `readHeaders` ignores the order of the headers and the case of their names. Cloudflare leaves out the value of a secret header, so deploy can't notice a change to it.
- `update` sends the headers only when they changed, because Cloudflare accepts them only for a generic webhook. Without them, the `PUT` keeps the live ones.
- `read` leaves out `Url`, which can't be updated, so drift in it can't start a replace.
- `Url` and `Secret` are immutable, so the planner refuses a credential in them (`assertNoReplaceOnlyCredential`). State keeps their plain values.

## Tunnels

`Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute` and `TunnelHostnameRoute` (`packages/cloudflare/src/resources/tunnels/`) are generated from the `*.resource.json` files next to them. They have no `find`, because it would take over resources that deploy didn't create. Cloudflare refuses a duplicate with a 409, so a create that is sent again fails instead of returning the ID of the existing resource.

- `read` counts a resource with a `deleted_at` as missing. Cloudflare still returns a deleted tunnel with status 200, so a check for 404 alone would never create the tunnel again. The decision `deletedWhenSet` generates the check.
- `TunnelSecret` is required, because the blueprint doesn't say how to clear it.
- `Comment` of `TunnelVirtualNetwork` is required, because Cloudflare refuses a create without it.
- `VirtualNetworkId` of `TunnelRoute` is required. Cloudflare chooses the default network for a route without one, and a `PATCH` keeps the network that it leaves out, so an update couldn't clear it.
- `TunnelRoute` and `TunnelHostnameRoute` check `Network` and `Hostname` against a pattern, because the blueprints don't say how Cloudflare rewrites other forms. The pattern can't check that a range starts at its first address.

`TunnelConfiguration` (`packages/cloudflare/src/resources/tunnels/tunnel-configuration.ts`) is hand-written, because its create is a `PUT` that would replace the configuration of someone else.

- `create` reads the tunnel and its configuration first. It refuses a configuration with a setting in it. A new tunnel already has an empty one, and so has a tunnel after the `DELETE`, so `read` counts an empty configuration as missing.
- `create` also refuses a tunnel without `remote_config`, because the `PUT` changes a locally managed tunnel for good.
- After a create with an unknown outcome, the next deploy finds the configuration and refuses it. The error names the request that resets it.
- The schema refuses a `service` with a user name or password in its URL, which would get into the state. `read` replaces one that someone set outside Notation with `hidden`, so deploy still repairs the rule.
- The class doesn't manage `warp-routing`, which the blueprint lists only as an output.

## Infrastructure Targets

`InfrastructureTarget` (`packages/cloudflare/src/resources/infrastructure-targets/infrastructure-target.ts`) is hand-written, because the blueprint lists a batch call as an alternative for the create and the delete, and because `Ip` needs checks that a decisions file can't express. It has no `find`, because it would take over a target that deploy didn't create. Cloudflare refuses a second target with the same address and virtual network, or the same hostname of a hostname target.

- `virtual_network_id` is required for each address. Cloudflare fills in the default network for an address without one and returns its ID, so every deploy would plan the same change.
- `Ip` and `Hostname` accept only lowercase, and `Ip` only the shortest form of an IPv6 address. The blueprint doesn't say how Cloudflare rewrites other forms.
- `read` leaves out an address family without an `ip_addr`, because the blueprint doesn't say how Cloudflare returns a family that the target doesn't have. It also leaves out `TargetType`, which Cloudflare can't change.
- `update` sends a `PUT`, which clears what it leaves out.
- `deriveParams` checks `TargetType`, `Ip` and `Hostname` together. A new `TargetType` deletes the target first, so a combination that only Cloudflare refuses would leave the user without a target.

## Lists

`RulesList` (`packages/cloudflare/src/resources/lists/rules-list.ts`) is generated from `rules-list.resource.json`. It isn't called `List`, because the Blood package already has a `ListOptions` for R2. It has no `find`, because that would take over lists that deploy didn't create. Cloudflare refuses a second list with the same name with a 400 and the code 10021, so a create that is sent again fails instead of returning the ID of the existing list.

- `rejectChange` refuses each replace that `--override-loss-protection` doesn't allow, because the items would be lost. `read` leaves out `ListName` and `Kind`, which can't be updated, so drift in them can't start a replace.
- `Description` is required, because the blueprint doesn't say how to clear it.
- `ListName` allows only lowercase letters, digits and underscores. Cloudflare's sources disagree about uppercase letters.

## Magic Transit

The classes are in `packages/cloudflare/src/resources/magic-transit/`. They have the checking level `untested`, because the test account doesn't have the product, and `untested: true` disables replacement. Most are generated from their decisions. `MagicTransitSite`, `MagicTransitSiteAcl` and `MagicTransitSynProtectionRule` are hand-written, because they have optional params that some users can't give a value, such as the second connector of a site:

- The blueprints don't say how to clear an optional param. `refuseUnset` (`packages/cloudflare/src/resources/refuse-unset.ts`) makes `rejectChange` refuse a config that no longer sets one. The generated classes make such params required instead.
- `update` sends a `PATCH` with the params that the config sets.
- `read` of `MagicTransitSiteAcl` returns only the lists of a LAN that the params set. Cloudflare can add `lan_name` and other lists, and comparing them would plan the same update on every deploy. The class has no `lan_name`, because Cloudflare derives it from `lan_id`.

`MagicTransitSiteNetflowConfig` is keyed by its site. `create` reads it first and refuses an existing one, and `requireCreateResult` stops a later deploy from taking over a create with an unknown outcome. `Members` of `MagicTransitRedundancyGroup` is write-only, because a read returns `member_data` instead, whose shape the blueprint doesn't give.

## AI Gateway

The classes are in `packages/cloudflare/src/resources/ai-gateway/`. `AiGatewayPolicy`, `AiGatewayModelAlias`, `AiGatewayDataset` and `AiGatewayCustomProvider` are generated from their decisions. The others are hand-written:

- `AiGateway` reads the gateway before each `PUT` and repeats the live value of each setting that the config leaves out. The blueprint doesn't say whether Cloudflare keeps or clears a setting that a `PUT` leaves out. The same read lets `update` refuse a change that could delete logs, or that could remove a Stripe setting. These checks are in `update` and not in `rejectChange`, because only the live gateway shows a limit that was raised outside notation or never set in code.
- `AiGatewayCustomDomain` has the computed primary key `CnameTarget`, although `Hostname` identifies the domain. Only the create returns the target, and deploy keeps a value from a create only as a key or a credential. Requests don't send it. Create doesn't wait for the status `active`, because that needs a DNS record with the target.
- `AiGatewayCustomProviderCost` leaves out `cost_in` and `cost_out`, because the blueprint doesn't say how they relate to `token_pricing`, which Cloudflare requires.

There is no class for `cloudflare/ai-gateway/policy-draft`. A committed draft becomes a live policy with the same ID, and a later draft of that policy has the ID too. Deploy couldn't tell that draft from its own, and would overwrite or discard it.

## Workflows

A Cloudflare workflow runs the version that its Worker had at the workflow's last `PUT`, so deploy has to send the `PUT` again after each new version of the Worker. The reconciler doesn't update a resource only because its dependency changed. `Workflow` (`packages/cloudflare/src/resources/workflows/workflow.ts`) therefore records the Worker's version in the param `ScriptVersionId`, which it takes from the output `VersionId` of `WorkerScript`. The `PUT` doesn't send the param.

`deriveParams` returns `ScriptName` and `ScriptVersionId` as output refs, and doesn't read the output. When a deploy replaces the Worker, plan doesn't know the new Worker's outputs. If `deriveParams` read one, every derived param would be unknown at plan. An unknown `AccountId` looks like a replace, so `rejectChange` would refuse the deploy.

`VersionId` is optional, so the state of a Worker that was deployed before notation recorded it stays valid. The Worker's next update records it, and that update also changes `ScriptVersionId`. After an update, `WorkerScript` waits up to 20 seconds for Cloudflare to list the new version. If Cloudflare takes longer, state keeps the previous `VersionId`, and the workflow stays on the old version until the next update of the Worker or the workflow.

The same `PUT` creates and updates a workflow, so Cloudflare never refuses a create because the name is taken. `create` calls `getWorkflow` first, and fails when the workflow exists. As with `VectorizeIndex`, a replace deletes data, so `rejectChange` refuses it, and `read` leaves out `Jurisdiction`. `update` sends `Jurisdiction`, so Cloudflare refuses the update of a workflow that was created again in another region.

Cloudflare answers an invalid param with `workflows.api.error.body`, and a line break in a cron expression with the server error `10001`, which would make the outcome of a create unknown. The schema checks what it can before deploy, and `create` and `update` replace the message with one that says what to check.

### Workflow declarations

`$workflow` (`packages/cloudflare/src/workers/workflow.ts`) carries the same mark as `$durableObject`, `@declaration shared: id; runtime: class`. `hostOf` (`packages/cloudflare/src/workers/worker.ts`) picks the Worker that runs the workflow in the same way as the Worker that hosts a namespace. The `WorkerGroup` of that Worker adds the `Workflow` resource with the ID `cloudflare:workflow:<id>`. The ID doesn't include the Worker, so when another Worker exports the class, deploy updates the workflow.

`Workflow` depends on its Worker, so a binding with a ref to `WorkflowName` would form a cycle. The binding therefore has the name as a plain string. `workflowName` (`packages/cloudflare/src/id.ts`) makes the name `<app>--<stage>--<id>` from the scope, without an instance suffix, so it is known before deploy. Cloudflare accepts an upload that binds a workflow that doesn't exist yet. Until the `PUT` creates the workflow, `create()` on the binding fails with `workflow.not_found`. After that, the binding works without another upload.

A Worker that binds the workflow of another Worker depends on that Worker through `script_name`, but not on the workflow. Two Workers can bind each other while one of them runs a workflow that the other binds. With a dependency on the workflow, the workflow would be in that cycle too, and it reads `VersionId` of its Worker. If that Worker is the placeholder of the cycle, deploy changes `VersionId` when it completes the cycle, so `placeholderReads` would refuse the read.

### Script triggers

`WorkflowsScriptTriggers` (`packages/cloudflare/src/resources/workflows/workflows-script-triggers.ts`) manages all event triggers of a Worker. The PUT replaces the list, so `create` calls `getScriptTriggers` first and fails when the list has a trigger. The check and the PUT run in a queue for the Worker (`inChangeQueue`), so the second of two resources for one Worker fails too. Cloudflare answers with an empty list when there are no triggers, whether or not the Worker exists, so `read` then throws `ResourceNotFoundError`. Cloudflare keeps the triggers of a deleted Worker, so they have to be deleted on their own.

Cloudflare orders the triggers, their filter keys and their targets, and joins triggers with the same type and filter. `read` compares an entry for each target of each trigger, and returns the config's list when both have the same entries. `deriveParams` doesn't put the config in Cloudflare's order. It would have to read the names of the targets, which plan doesn't know when their Worker is replaced, and then `AccountId` and `ScriptName` would be unknown too.

Cloudflare keeps the triggers when a target workflow is deleted, also when a workflow is created again with the name. No test shows whether they start the new workflow, because Cloudflare bills for instances. `blocksDeleteOf` therefore makes a replace of a workflow delete the triggers first and set them again. This doesn't cover a workflow that was deleted outside notation. Deploy creates it again, and leaves the triggers as they are.

## Containers

### Image build hashing

`hashBuildInput` (`packages/cloudflare/src/resources/containers/build-context.ts`) computes a length-prefixed SHA-256 over `PLATFORM = "linux/amd64"`, sorted `BuildArgs`, `Dockerfile` bytes, and a sorted recursive walk of `Context`. The walk hashes file bytes, octal permissions, symlink targets, and directory modes while skipping `.git`, normalising path separators to `/`, and ignoring `.dockerignore`.

`ContainerImage` (`packages/cloudflare/src/resources/containers/container-image.ts`) uses the first `32` hex characters as `Tag` (`TAG_LENGTH = 32`) and marks `Context`, `Dockerfile`, and `BuildArgs` as `hidden: true`.

### Registry operations

- **`create`** – Verifies Docker via `docker info --format {{.ServerVersion}}` and runs `docker build --load --platform linux/amd64 --provenance=false`. It fetches 15-minute `push`/`pull` credentials from `POST .../containers/registries/registry.cloudflare.com/credentials`, authenticates with `docker login --password-stdin`, and pushes the image.
- **`read`** – Requests `pull` credentials and sends `HEAD https://registry.cloudflare.com/v2/<namespace>/<repo>/manifests/<tag>` via `manifestDigest` (`packages/cloudflare/src/api/image-registry.ts`). It uses `Basic` auth (username `v1`, `credentials.password`), a `30_000` ms timeout, and OCI/Docker manifest `Accept` headers, returning `registry.cloudflare.com/<namespace>/<repo>@<digest>` as `Image`. `delete` is a no-op.

### Application rollouts

`ContainerApplication` (`packages/cloudflare/src/resources/containers/container-application.ts`) sets `blocksDeleteOf: [WorkerScript.type]` so replacing a hosting Worker deletes its container application first. `containerApplicationName` (`packages/cloudflare/src/id.ts`) formats names as `<app>-<stage>-<base>-<hash8>` (prefixed with `c-` if starting with a digit) because Cloudflare rejects `--` and leading digits or hyphens.

- **`create`** – Looks up the namespace with `findScriptNamespace`, and fails with a plain error naming the class and the Worker when Cloudflare lists none. It retries code `1606` (`DURABLE_OBJECT_NOT_FOUND`) with `ResourceOperationPendingError`, and fails with a plain error on `1608` (`DURABLE_OBJECT_ALREADY_HAS_APPLICATION`) and on the `1602` that reports a taken name, so deploy does not take over a conflicting application. After an interrupted create, `find` requires an exact match on both name and Durable Object namespace ID. The resource sets `readLagsCreate`, because Cloudflare can report a new application as not found for about a second.
- **`update`** – Sends `PATCH` for `MaxInstances` and `POST .../rollouts` with `strategy: "rolling"`, `kind: "full_auto"`, `step_percentage: 25`, and `target_configuration: rolloutTarget(state.Configuration, patch.Configuration)` (`packages/cloudflare/src/api/containers.ts`). `rolloutTarget` explicitly populates cleared keys (`environment_variables: []`, `network: {}`, `instance_type: "lite"`, `vcpu: 0.0625`, `memory_mib: 256`, `disk: { size_mb: 2000 }`) because Cloudflare merges rollout targets with the active configuration.
- **`rejectChange`** – `rejectNetworkModeChange` blocks switching between `"private"` and `"public"` unless `Name` changes to replace the application.

`ContainerRegistry` (`packages/cloudflare/src/resources/containers/container-registry.ts`) checks `findRegistry` before `createRegistry` and re-checks `findRegistry` on `delete` errors because Cloudflare does not return a distinct not-found error code.

## Secrets Store

### Store adoption

`SecretsStore` (`packages/cloudflare/src/resources/secrets-store/secrets-store.ts`) adopts the account's existing store via `listStores` (one per account). If none exists, it creates `DEFAULT_STORE_NAME = "default_secrets_store"` and re-adopts on concurrent creation races. Its `delete` handler is a no-op.

### Secret synchronisation

`SecretsStoreSecret` (`packages/cloudflare/src/resources/secrets-store/secrets-store-secret.ts`) calls Cloudflare through the Blueprints `SecretsStore` client and follows the blueprint `cloudflare/secrets-store/secret`. `findSecret` pages through `listSecrets` (`per_page=100`, `order=name`, `direction=asc`, `search=<name>`). Because `search` also matches part of a name or a comment, it keeps only `item.name === name && item.status !== "deleted"`. A `not found` answer, such as `store_not_found`, means there is no secret.

`writeSecret` looks the secret up by name. It sets the value of one that exists with `updateSecret` (`PATCH .../secrets/<secretId>` with `{ value }`, which keeps scopes and comment), and otherwise calls `createSecrets` with `[{ name, value, scopes: ["workers"] }]`. When the create answers `already exists`, another write made the secret after the lookup, so it finds the secret again and sets its value.

Cloudflare answers each write with the secret `pending`, and makes it `active` within seconds. Until then, create and update throw a `ResourceOperationPendingError` whose callback context holds the `SecretId`. The next attempt only reads that secret with `getSecret`, and writes the value again if the secret is gone. `SecretsStoreSecret.delete` looks up the current `SecretId` by name before calling `deleteSecret`, and ignores `not found`.

## Account tokens

### Permission scope resolution

`AccountToken.deriveParams` (`packages/cloudflare/src/resources/tokens/account-token.ts`) normalises `Policies`, `Condition`, and second-precision UTC timestamps (`toSeconds`), then resolves each permission group name via `GET .../tokens/permission_groups?name=<name>` (`tokens.listPermissionGroups`), whose `name` filter matches exactly and with case (blueprint `cloudflare/tokens/account-token` 2.3.0).

To disambiguate groups that share a name across scopes, `groupId` extracts scopes from `policy.resources` keys by stripping each trailing `.segment`:

```ts [packages/cloudflare/src/resources/tokens/account-token.ts]
const scopes = Object.entries(resources)
  .flatMap(([key, value]) =>
    typeof value === "object" ? Object.keys(value) : [key],
  )
  .map((key) => key.slice(0, key.lastIndexOf(".")));
```

### Create with an unknown outcome

Cloudflare returns a token's `Value` only on `tokens.createAccountToken` and `tokens.rollAccountToken`, so a token that a create with an unknown outcome made can't be taken over. Cloudflare doesn't keep token names unique (blueprint `cloudflare/tokens/account-token` 2.3.0, `identity`), so a token found by its name may belong to someone else. `AccountToken` therefore has no `find`: the reconciler has no lookup, the create fails with `ResourceCreationUnknownError`, and the "creating" record makes the next deploy create the token again. `create` adds the token's name to the error and asks the user to delete the stray token. Notation deletes no token whose `TokenId` it didn't record.

When Cloudflare answers the create, deploy records the `TokenId` before it reads the token. If the read doesn't finish, the next deploy or destroy uses the recorded token. Only a process or a deployment hold that is lost between Cloudflare's create and that write leaves a token without a record (see [Recovery](./recovery.md#acknowledged-creates)).

`AccountToken.rotate.Value` calls `tokens.rollAccountToken` (`PUT .../tokens/<id>/value`). `read` returns `{}` for an absent `Condition` so externally removed IP filters show as drift. `update` sends the name and only the params in the patch, because a PUT keeps what it leaves out. It sends `{}` for `condition` and `null` for `expires_on` and `not_before` to clear a setting, but only if the recorded state has that setting. `read` leaves out a limit that the config doesn't have, so the state shows which limits came from the config. `update` also restores a time that someone else removed, because `read` doesn't report it as drift.

`create` throws before calling Cloudflare for an `ExpiresOn` that has passed, since Cloudflare creates such a token already expired. `create` and `update` throw before calling Cloudflare for a policy that maps a resource to an empty map. Cloudflare answers such a create with a 500 that doesn't say what to change. It refuses such an update, but applies its other changes, such as a new name, and keeps the old policies. A 403 with code 9109 on any token call is rethrown with the permission that deploy's token needs, and the Cloudflare error as its `cause`.

## Stateless resources

`@notation/cloudflare/stateless` (`packages/cloudflare/src/stateless/index.ts`) exports `kv` (`StatelessKVNamespace`, `StatelessKVValue`), `workers` (`StatelessWorkerScript`, `StatelessWorkerSubdomain`), and `stateCoordinator`. Each stateless resource wraps its stateful class via `stateless()` from `@notation/resource`, which whitelists observable `config` fields, rejects `CredentialRef` values on non-sensitive fields, and rejects stateful dependencies (`StatelessResource.unwrap`).

During `deployStateless`, each driver receives a `StatelessDeployContext` (`until`, `change`, `credential`). Because stateless deploys keep no local or remote database, every driver reconciles strictly from live Cloudflare reads, takes no deployment lock, and performs no orphan deletions.

### Stateless KV recovery

`KVNamespace` defines `read` directly. `KVValue` gets `read` and `update` from `kvOperations`. The resource builder preserves these methods in the instance type, so removing one breaks the corresponding driver at compile time.

`StatelessKVNamespace` (`packages/cloudflare/src/resources/kv/kv-namespace.stateless.ts`) accepts only `Title` and reconciles by exact title lookup:

- **Lookup and verification** – `read()` calls `findByTitle` (scanning every page and failing with `Ambiguous title` on duplicates), then calls `resource.read(key)` and checks `live.Title === Title` (throwing `Lookup mismatch: Title` if the namespace was renamed concurrently).
- **Create and propagation** – When no matching namespace exists, `deploy` creates it inside `context.change("create", ...)` and polls `read(created.NamespaceId)` via `context.until`, throwing `ResourceOperationPendingError` (`retryAfterMs: 1000`) until Cloudflare lists and returns that ID. If `findByTitle` returns a different ID than `created.NamespaceId`, `deploy` aborts instead of adopting the wrong namespace.
- **Ambiguous creates** – `create` looks for the title after a call with an unknown outcome. If no lookup finds the namespace, it throws `ResourceCreationUnknownError` and the run stops without retrying the write; the next deploy finds and adopts the namespace by `Title`.

`StatelessKVValue` (`packages/cloudflare/src/resources/kv/kv-value.stateless.ts`) avoids negative-read caching and waits out new-namespace lag:

- **List-before-read** – `read()` calls `keyExists(key)` (`kv.listKeys`) before calling `resource.read(key)`. Skipping `getValue` for absent keys avoids priming Cloudflare's negative-read cache, which would otherwise hide the subsequent `PUT` for up to ~60 seconds.
- **Pending retries** – `NamespaceNotFound` (`10013`) and `ResourceNotFoundError` during `read()` throw `ResourceOperationPendingError` (`retryAfterMs: WRITE_CHECK_INTERVAL_MS = 2_000`) so a newly created namespace or propagating key can settle.
- **Idempotent write and confirmation** – When `live?.Value === params.Value`, `deploy` returns without writing. Otherwise it runs `create` or `update` and polls `read()` every `2_000` ms until `result?.Value === params.Value`.

### Stateless Workers recovery and ownership

`StatelessWorkerScript` (`packages/cloudflare/src/resources/workers/worker-script.stateless.ts`) requires an explicit `name` (validated by `assertWorkerId`) and non-empty `owner`, and wraps a stateless `fs.File` dependency (`code`).

#### Ownership and live-state observation

`owned()` calls `readWorker` and verifies that `worker.tags?.filter((t) => t.startsWith("notation:owner:"))` deep-equals `[notation:owner:<owner>]`. Any existing Worker with missing, different, or multiple owner tags throws `Unowned Worker` before any write.

`observeWorkerVersion` inspects live state before deciding whether to publish:

| Observed Cloudflare state | Result |
| :--- | :--- |
| `listDeployments` returns `10007`, `listVersions` returns `404`/`10007`, or `getVersion` returns a non-throttled pending error | Returns `"pending"` and retries |
| No serving deployment and no uploaded versions | Returns `"empty"` |
| Gradual rollout or `< 100%` traffic allocation | `versionForUpdate` throws immediately |
| Upload exists with no deployment, or `newest !== serving` (rollback or undeployed upload) | Fails with an explicit reason instead of overwriting |
| Single serving version equals `newest` | Fetches `modules`, hashes `content_base64` with SHA-256, and compares `MainModule`, `CodeSha256`, `CompatibilityDate`, and sorted `CompatibilityFlags` |

Waiting up to 20 seconds (`resumeAfter`) before treating an existing owned Worker as `"empty"` protects interrupted installs. Cloudflare soak tests saw `listDeployments` lag up to 14.3 seconds after a version deploy, so an immediate `"empty"` read could otherwise publish a second copy of an already-published version.

#### Bindings, Durable Objects, and secret revisions

`checkBindings` validates inputs before making any API call. Binding and secret names must be unique and non-blank, every hosted Durable Object class needs a matching `durable_object_namespace` binding and unique `id`, and container-backed Durable Objects fail (`Containers require state`).

`compare` checks the live serving version against desired config:

- **Durable Object exports and namespace identity** – `compare` rejects any change to `version.exports` (`Refusing to replace Durable Object exports`), records each hosted class's live `namespace_id` before publishing (`before.namespaces`), and fails after publishing if `after.namespaces` differs (`Durable Object namespace changed`).
- **Strict binding parsing** – Every non-secret live binding must pass `bindingSchema` (`packages/cloudflare/src/api/workers.ts`, which includes `version_metadata`). `compare` strips only Cloudflare's default `environment: "production"` on `service` bindings and `namespace_id` on `durable_object_namespace` bindings, rejecting unmanaged `secret_text` bindings, unknown binding types, or extra fields such as a service binding `entrypoint`.
- **Stateless secret revisions** – For a bare credential reference, `secretVersions` requires a non-empty `$credential.version`. For `{ secret: ref }` or `{ secret: writer, initialValue }`, it uses `"initial"` instead. It hashes `JSON.stringify([name, version])` with SHA-256 (`base64url`), joins the sorted hashes with spaces into `workers/message`, and rejects totals over Cloudflare's 1000-byte limit. If the live version carries both the `secret_text` binding and that hash, `deploy` inherits the secret without loading its value. Otherwise it writes the current value for a bare reference and refuses to replace a wrapped secret on a published Worker.

`Observability`, `Logpush`, and `TailConsumers` default to disabled/empty. When an existing Worker's log settings differ, `updateSettings` calls `editWorkerSettings` without publishing a new version and polls `owned` until `readLogSettings` matches.

#### Ambiguous responses on upload and subdomain

Network drops, timeouts, and 5xx errors after Cloudflare executes a write surface as `ResourceCreationUnknownError`. Both stateless Worker resources confirm ambiguous writes from live state instead of blindly repeating mutations:

- `StatelessWorkerScript` puts a fresh UUID in `annotations["workers/tag"]` before uploading. Normally it waits for the version ID from the response to serve traffic. If the response is lost, it has no ID, so it waits for a serving version with the same UUID instead. It then checks the code, bindings, secret revisions and, on upgrade, the namespace IDs it read before publishing.
- `StatelessWorkerSubdomain` skips the write if the route is enabled and its preview setting matches. If `resource.create` throws `ResourceCreationUnknownError`, the driver polls `readSubdomain` for those same two conditions. If they never match, the pending error retains the original failure as its cause.

### State coordinator

`stateCoordinator` (`packages/cloudflare/src/stateless/state-coordinator.ts`) composes a file, script, and subdomain to host a remote `@notation/durable` state server on Cloudflare Workers:

1. `fs.File(`${id}:code`)` hashes and tracks the prebuilt `options.bundle` file.
2. `workers.WorkerScript(id)` deploys the bundle with `name`, `owner`, `CompatibilityDate: "2026-10-12"`, `CompatibilityFlags: ["nodejs_compat"]`, `DurableObjectNamespaces: [{ id: "state", className: "State" }]`, `Bindings` (`STATE_DO` Durable Object namespace and `VERSION` `version_metadata`), and `Secrets: { STATE_TOKEN: options.token }`.
3. `workers.WorkerSubdomain(`${id}:route`)` enables `workers.dev` with `PreviewsEnabled: false` and is returned so callers can reference `outputRef("Url")`.

Disabling `PreviewsEnabled` keeps version-prefixed preview URLs off the state coordinator endpoint and allows script names up to 63 characters. The bundled `packages/cloudflare/src/services/runtime.mjs` exposes `VERSION.id` via `/health`.

`State` in `packages/cloudflare/src/services/state.mjs` extends the Durable Object of `@notation/durable`. It refuses a write to a record by an execution that doesn't have the hold of the deployment. The TypeScript engine connects over WebSocket, and the Blood engine sends each operation as a `POST`.

The [managed store](./state-store.md#managed-store-lifecycle) declares `stateCoordinator` with the app as owner and the bundled runtime as code. `WorkerSubdomain.read()` calls `WorkerScript.read()` to verify ownership, the serving version, `STATE_TOKEN` and the local `State` namespace binding. It returns the `workers.dev` URL, serving version and route status. Core checks the pinned origin before deployment. The script inherits `STATE_TOKEN` on upgrades.

For the **standalone** `stateCoordinator` helper, an unchanged token version inherits `STATE_TOKEN` during bundle upgrades. Bumping the version publishes a new secret on the same Durable Object namespace. For dual-slot rotation, compose `workers.WorkerScript` and `workers.WorkerSubdomain` directly with both `STATE_TOKEN` and `STATE_TOKEN_NEXT`.
