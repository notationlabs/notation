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

The old Blood engine can plan against the new coordinator but cannot deploy or destroy. The old TypeScript engine can still write without the new checks. Running the old state command can downgrade the coordinator for all stages.

### Cloudflare queues

`notation.cloudflare.queue()` now returns a `Queue` handle. Keep the same ID and name. The ID must fit in 1 to 64 bytes. If you previously stored the result as a `notation.Output`, call `queue_id()` on the handle.

```blood
let jobs = notation.cloudflare.queue(id: "queue:jobs", name: "$prefix--jobs")
let queue_id: notation.Output = jobs.queue_id()
```

Use `jobs.name()` for the queue name output. Pass `.Queue(jobs)` directly to a Worker binding or R2 notification. You can now [declare consumers and tags, send messages and handle batches](docs/providers/cloudflare/queues.md). [`sim`](docs/cli/sim.md#cloudflare-queues) delivers messages to local consumers.

### Deploying Blood apps

- The Blood engine can create, upgrade and use shared state, read and write built-in credentials and deploy [stateless Workers](docs/providers/cloudflare/workers.md#stateless-workers) and [KV](docs/providers/cloudflare/kv.md#stateless-kv) without Node.js. Install curl 8.3 or newer for HTTPS and `op` for 1Password. See [when you need Node.js](docs/cli/overview.md#nodejs-companion-features).
- Both engines use Blood to package single files and Lambda executables. No system `zip` command is required. Keep matching archives. Rebuilding a missing ZIP can change its hash and trigger a Lambda upload. Keep the executable under 250 MiB and the direct upload at or below 50 MiB.
- The coordinator checks the lock on each resource write. Both engines check before provider changes. Requests already sent can still succeed. After an interruption, [check unfinished creates](docs/core/recovery.md#unfinished-creates) and retry against the same store. After an interrupted delete, either engine checks readable resources before reusing their outputs, even with drift detection off. Switching engines preserves provider fields, tagged values and credential revisions.
- Live plans can read independent resources in parallel. The CLI redacts known credential values from diagnostics. Keep ignored dotenv files that hold generated values. A stateless Worker can inherit unchanged secret bindings when publishing new code.
- Workers can bind [D1](docs/providers/cloudflare/d1.md), [Workflows](docs/providers/cloudflare/workflows.md), Vectorize and Artifacts. You can manage D1 database tags and host a workflow on one Worker while calling it from another.
- `--config ./package.blood` selects the Blood project. The installer reports build progress. The CLI explains failed builds, configuration errors and refused cloud requests. After a successful stateful live deploy, the Blood engine shows public Worker URLs in pretty mode. [Watch](docs/cli/watch.md) batches edits for 50 ms and explains how to retry. The simulator reports why it stopped.

### Deploying TypeScript apps

- The CLI stops if a class in your app changes a built-in type, such as a `rejectChange` on a subclass of `queues.Queue`. The Blood engine doesn't run that class. The message names the class and what it changes. See [classes that change a built-in type](docs/core/moving-from-typescript.md#classes-that-change-a-built-in-type).
- The CLI finds `@notation/cli` in the root `node_modules` of a workspace. You no longer need a copy in the app's folder.
- An app can use any AWS credentials that the AWS SDK finds, such as the role of a container. The AWS CLI isn't needed.
- Operations of your own resource classes run at the same time, as in the TypeScript engine.
- When you switch engines, your classes keep properties set to `undefined` in params and outputs. Blood used to drop those properties and could repeat an update. In `plan --json`, undefined array entries appear as `null`, and literal objects with a `$type` field keep their original shape.
- `plan` reads independent resources at the same time, as for Blood apps.
- An error in your declarations is the last thing that the command prints.
- After a deploy by the TypeScript engine, the Blood engine no longer plans an update for params that the app leaves undefined, such as the `Secrets` of a Worker without secrets.

### Calling the provider APIs directly

The AWS and Cloudflare `Client.Curl` layers now require `notation.Lock`. Use `notation.Lock.Unused` only outside a locked deployment. Cloudflare `read`, including `worker_script.read` and `worker_subdomain.read`, needs `std.tasks.Tasks`. `notation.cloudflare.account_token.roll` returns a `notation.Secret`. Keep it wrapped until the operation that sends it.
