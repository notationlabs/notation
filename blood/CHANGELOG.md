# Blood release notes

## Unreleased

### Upgrading from v0.40.0

**If you share state, pause CI and watchers first.** Let deploys and destroys finish in every stage on the coordinator. Even a live plan with the new CLI requires the updated Worker.

1. [Update the commands and the project](docs/cli/overview.md#install) on every machine. Run the installer for the new Git tag. Set the same tag for `notation` in `package.blood`, run `blood pkg lock` and commit `package.blood` and `package.lock`. If you use the TypeScript CLI, update it and the framework packages to match. If you copy the binary, keep its matching `notation-coordinator.mjs` beside it.
2. Keep the app, stage, resource IDs, secret destinations and `NOTATION_TRACK_KEY` unchanged. Apply the [queue migration](#cloudflare-queues) below if needed.
3. Follow the instructions for your store before restarting jobs.

| Store | What to do |
| --- | --- |
| Shared | Keep the Worker, namespace, URL and original single-line token. Run [`notation state deploy --live`](docs/cli/state-deploy.md#upgrade-the-runtime) once for a managed store. For an external store, ask its operator to update the coordinator in place. Run `notation plan --live` for each stage. |
| Local SQLite | Keep `.notation/workflows.db` or your existing `NOTATION_DATABASE_PATH`. Run `notation plan --live`. No store upgrade is needed. |
| Stateless | Keep the same Worker identity and generated credentials. Check the serving version and bindings, then run `notation deploy --live` with one writer. There is no plan or destroy. |

Changing stores does not move records. If you select shared state and only your local database has records for the stage, the CLI stops. [Keep using that database](docs/core/state.md#before-sharing-a-stage) to keep the resources. If both stores have records, the CLI warns and uses the shared store.

The old Blood engine can plan against the new coordinator but cannot deploy or destroy. The old TypeScript engine can still write without the new checks. Running the old state command can downgrade the coordinator for all stages.

### Cloudflare queues

`notation.cloudflare.queue()` now returns a `Queue` handle. Keep the same ID and name. The ID must fit in 1 to 64 bytes. If you previously stored the result as a `notation.Output`, call `queue_id()` on the handle.

```blood
let jobs = notation.cloudflare.queue(id: "queue:jobs", name: "orders--dev--jobs")
let queue_id: notation.Output = jobs.queue_id()
```

Use `jobs.name()` for the queue name output. Pass `.Queue(jobs)` directly to a Worker binding or R2 notification. You can now [declare consumers and tags, send messages and handle batches](docs/providers/cloudflare/queues.md). [`sim`](docs/cli/sim.md#cloudflare-queues) delivers messages to local consumers.

### Replacements and credentials

- Give the machines that plan and deploy access to the credential **values** for a replacement and any dependents that must be recreated. An unchanged revision is insufficient. For known replacements, both engines check available sources before making cloud changes. If a check fails, restore access to the named source and retry. A source that depends on a new or replaced resource must wait for its inputs.
- For a KV value at the same key, `--replace` deletes the old value before creating the new one, even if you also edit the value. Changing the key creates the new value first. Resources with generated physical names also replace create-first. Review [replacement order](docs/cli/deploy.md#replacement-order) for downtime and data loss.
- If a late token rotation changes a binding already deployed, Blood refreshes the consumer and its readers. If a refresh fails, fix the error and deploy again promptly. Some consumers may still use the revoked token.

### Interrupted deployments

- Press Ctrl-C once and let Blood record the results of calls in progress. After a crash, [check unfinished creates](docs/core/recovery.md#unfinished-creates) and retry against the same store. Both engines check lock ownership before provider changes. The coordinator rejects late writes after another run takes the lock. A request already sent can still succeed.
- If a replacement loses its reply and lookup finds the old key, both engines keep the old and new dependencies so destroy can still remove resources in order.
- After an interrupted delete, plan treats provider IDs and computed outputs as uncertain. If you still declare the resource, deploy checks whether it exists before reusing its outputs, even with drift detection off. This requires a provider read operation.
- Either engine can continue from the other's records. Provider fields, tagged values and credential revisions survive the switch. If a provider is unavailable during cleanup, Blood keeps the affected records and their dependencies, including dependencies of retired instances.

### Running Blood apps

- The Blood engine can create, upgrade and use shared state, read and write built-in credentials and deploy [stateless Workers](docs/providers/cloudflare/workers.md#stateless-workers) and [KV](docs/providers/cloudflare/kv.md#stateless-kv) without Node.js. Install curl 8.3 or newer for HTTPS and `op` for 1Password. See [when you need Node.js](docs/cli/overview.md#nodejs-companion-features).
- Both engines package single files and Lambda executables without a system `zip` command. Keep matching archives. Rebuilding a missing ZIP can change its hash and trigger a Lambda upload. Keep the executable under 250 MiB and the direct upload at or below 50 MiB.
- Workers can bind [D1](docs/providers/cloudflare/d1.md), [Workflows](docs/providers/cloudflare/workflows.md), Vectorize and Artifacts. You can manage D1 database tags and host a workflow on one Worker while calling it from another. Stateless Workers can inherit unchanged secrets when publishing new code.
- If the project has both configuration files, `--config ./package.blood` selects the Blood app.
- [Watch](docs/cli/watch.md) batches Blood edits for 50 ms. After a failed deploy, fix the error and save again. The CLI reports build progress, redacts known credentials from diagnostics and prints public Worker URLs after a successful stateful live deploy in pretty mode.

### TypeScript apps on the Blood engine

- Keep Node.js and a matching `@notation/cli` in the app or a parent workspace. Blood can use the app's AWS SDK credentials, including container roles, without the AWS CLI.
- If your class changes a built-in operation or rule, such as `rejectChange`, use `--engine typescript` or [remove the override](docs/core/moving-from-typescript.md#classes-that-change-a-built-in-type). Blood stops before applying changes it cannot honour.
- The Blood engine reads independent resources concurrently during live plans for both languages. Operations on your TypeScript classes can also overlap. Keep request-specific values out of shared variables.
- TypeScript providers retain explicit `undefined` properties across calls. An omitted optional setting no longer causes an update just because TypeScript recorded it as `undefined`. In JSON plans, undefined array entries appear as `null` and literal objects keep their `$type` fields.
- On Linux, watch picks up new files matching `files.runtime` even when you create the directory and files together.

### Provider errors

- If SQS cannot confirm a queue, check its name, AWS region and `sqs:GetQueueUrl` permission. An otherwise successful lookup without a queue URL stops the operation.
- Notation retries API Gateway conflicts caused by concurrent edits. A missing continuation page during a [route or authorizer lookup](docs/providers/aws/api-gateway.md#conflicts-and-interrupted-creates) stops recovery.
- A failed read of a Lambda signing configuration or a Worker's serving version no longer makes the function or Worker appear deleted. Check the provider error before retrying.
- After throttling, Notation repeats the checks for a KV key or current R2 settings before retrying the write.
- If an interrupted [queue consumer](docs/providers/cloudflare/queues.md#configure-the-consumer) create blocks a retry, verify which Worker owns the consumer before removing it.
- [Container recovery](docs/providers/cloudflare/containers.md#recovering-an-interrupted-application-create) checks both the application name and Durable Object namespace.

### Calling the provider APIs directly

The AWS and Cloudflare `Client.Curl` layers now require `notation.Lock`. Use `notation.Lock.Unused` only outside a locked deployment. Cloudflare `read`, including `worker_script.read` and `worker_subdomain.read`, needs `std.tasks.Tasks`. `notation.cloudflare.account_token.roll` returns a `notation.Secret`. Keep it wrapped until the operation that sends it.
