# notation deploy

Notation Deploy compiles your project, checks live drift, and creates, updates, and deletes cloud resources to match your code. If a deploy stops partway through, running it again skips resources that already finished.

## Usage

Always pass `--live` to manage real cloud infrastructure. Review the changes with [`notation plan`](./plan.md) first:

```sh [Terminal]
notation plan --stage prod --live
notation deploy --stage prod --live
```

Without `--live`, Blood apps run a local dry preview against `.notation/fake/<app>--<stage>.json` without calling cloud APIs, and print `This made no cloud calls, and doesn't show changes to handler code. Add --live to use the real cloud.` at the end.

On a first live deploy with a [managed shared state store](../core/state.md#managed-cloudflare-store) whose URL is not yet pinned, the CLI connects to or creates the Worker. In an interactive terminal outside CI, it prompts first:

```text [stderr]
Connect to state store orders-state or create it if missing? [y/N]
```

Add the printed URL to `SharedState` in `main.blood` and commit it so later commands connect directly. App deploys never upgrade an existing store Worker – run [`notation state deploy --live`](./state-deploy.md) to upgrade the store runtime.

Deploy builds function artifacts, acquires an exclusive hold on `<app>:<stage>`, and prints progress lines for each resource:

```text [Terminal]
Deploying orders-app:prod
→ create sqs-queue:orders aws/sqs/Queue
… create sqs-queue:orders aws/sqs/Queue
✓ create sqs-queue:orders aws/sqs/Queue
→ create lambda:create-order aws/lambda/LambdaFunction
… create lambda:create-order aws/lambda/LambdaFunction
✓ create lambda:create-order aws/lambda/LambdaFunction
```

For SQLite state, Deploy holds a 60-second lease and renews it every 15 seconds while cloud calls run. For shared state, Blood sends requests with `curl`. The coordinator checks the lock on every write and renews the lease.

**Deploy deletes removed resources without prompting.** Removing a resource from code deletes the live resource and its data. Run `plan --live` first to review deletions.

## Options

`notation deploy` accepts project, engine, output, and override flags. See [CLI flags](../reference/cli-flags.md) for validation rules.

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Selects `package.blood` or a TypeScript config file |
| `--stage <stage>` | Targets a specific stage instead of `default_stage` |
| `--live` | Targets real cloud providers and configured live state |
| `--engine blood` | Uses the native Blood reconciler |
| `--engine typescript` | Delegates the live deploy to `@notation/cli` |
| `--json` | Emits versioned NDJSON events on `stdout` |
| `--pretty` | Forces readable terminal lines |
| `--no-compile` | Deploys the previous build without recompiling |
| `--no-drift-detection` | Skips live `read` calls for unchanged resources |
| `--replace <id>@<hash>` | Forces replacement of a recorded resource instance |
| `--override-loss-protection <id>` | Allows data loss for an explicitly requested replacement |
| `--credential <id>.<name>@<hash>=<var>` | Supplies a non-rotatable credential from an environment variable |
| `--concurrency <count>` | Sets the maximum number of concurrent resource changes |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

`--concurrency` defaults to `10` and must be a whole number of at least `1`. `--engine` defaults to `blood`. Value flags accept either a space or `=` separator.

## Skipping compilation

Pass `--no-compile` with `--live` to deploy artifacts produced by an earlier [`notation compile`](./compile.md) run, such as in a separate CI build job:

```sh [Terminal]
notation compile --stage prod
notation deploy --stage prod --live --no-compile
```

Keep the generated artifacts under `.notation/build` together when transferring the build between jobs. `--no-compile` on `deploy` requires `--live`.

## Skipping drift detection

Pass `--no-drift-detection` to skip live `read` checks for resources whose desired parameters already match recorded state:

```sh [Terminal]
notation deploy --stage prod --live --no-drift-detection
```

Deploy still creates missing resources, applies parameter updates, reads newly created resources to confirm required outputs, and refreshes credential sources.

## Interrupted deploys

If a deploy stops partway through, run the same command again:

```sh [Terminal]
notation deploy --stage prod --live
```

The new deploy skips finished resources and attempts to recover interrupted creates when the provider supports lookup. How soon a re-run can acquire the stage lock depends on how the previous run ended:

| How the deploy stopped | When a re-run starts |
| :--- | :--- |
| Ctrl-C or `SIGTERM` | Immediately once the process releases the hold on exit |
| Crash or power loss | Within 60 seconds when the hold lease expires |
| Failed with an error | Immediately after resolving the cause |

With SQLite state, if another process still holds the lock, Deploy exits immediately with code `1` and reports `Another deploy of <app>:<stage> is running. Run the command again when it has finished.` Never delete the state database to clear a lock – doing so erases recovery records. See [Recovery](../core/recovery.md) for how unfinished creates and updates are handled.

## Request a replacement

Use `--replace <id>@<hash>` to recreate a recorded resource even when its parameters are unchanged. The 8-character hex `@<hash>` identifies the exact instance you inspected and prevents running a command meant for one stage against another.

Run `plan --live --replace <id>` first using the full resource ID shown in `plan` or the [dashboard](./dashboard.md):

```sh [Terminal]
notation plan --stage prod --live --replace sqs-queue:orders
```

Copy the `notation deploy` command printed at the bottom of the plan, which includes the resolved `@<hash>`:

```sh [Terminal]
notation deploy --stage prod --live --replace sqs-queue:orders@3c1f9a02
```

Deploy rejects `--replace` when the resource is missing from state, has been removed from code, is a credential source, has an unfinished create from an earlier crash, or lacks the 8-character `@<hash>`. For an unfinished create, run `deploy --live` without `--replace` first to finish recovery.

### Replacement order

Whether triggered by `--replace` or an immutable parameter change, Deploy replaces resources in one of two orders:

- **Create-first** – Creates the replacement first, updates dependents, and deletes the retired instance at the end of the deploy.
- **Delete-first** – Deletes blocking dependents and the current instance before creating the replacement.

Resources with generated physical names replace create-first. So do resources with `create_first`, such as a KV value, when a changed parameter forces the replacement. With only `--replace`, their key stays the same, so they replace delete-first, as do all others.

### Loss protection

Protected resources block replacements that would destroy stored data, including `VectorizeIndex`, `VectorizeMetadataIndex`, `Workflow`, `ArtifactsRepository`, and `ArtifactsNamespace`.

Pass `--override-loss-protection <id>` together with `--replace <id>@<hash>` to authorize the data loss:

```sh [Terminal]
notation deploy --stage prod --live --replace uploads@7b1e52c0 --override-loss-protection uploads
```

`--override-loss-protection` requires `--replace` for the same `<id>`. It does not bypass unrelated fixed-parameter errors, account changes on protected resources, removing a `Token` from `R2Catalog`, or changing network mode on `ContainerApplication`.

## Credential handling

Deploy never stores raw secret values in state. Credentials resolve in one of three ways depending on the producer:

| Producer | Behavior |
| :--- | :--- |
| Credential source | Reloads values on demand and updates consumers when the revision changes |
| Rotatable credential | Mints a new value automatically when no value is held in memory |
| Non-rotatable credential | Yields a value only at creation and fails if needed again without `--credential` |

### Passing credentials

When a non-rotatable credential must be supplied manually, export the new value in an environment variable and pass the variable name with `--credential <id>.<name>@<hash>=<variable>`:

```sh [Terminal]
export WEBHOOK_APP_SIGNING_SECRET="your-signing-secret"
notation deploy --stage prod --live --credential webhook-app.signingSecret@5d2e8b17=WEBHOOK_APP_SIGNING_SECRET
```

Passing a variable name keeps the secret out of shell history and process arguments. `--credential` requires `--live`, the 8-character `@<hash>`, a non-empty environment variable, and an installed provider that accepts manual credentials. It cannot target the same resource ID as `--replace` in the same deploy.

## Output formats

Deploy prints human-readable lines in interactive terminals and CI, and switches to `"version": 1` NDJSON events on `stdout` when piped outside CI or when `--json` is passed.

Compare the same resource creation in `pretty` and `json` modes:

::code-group

```text [pretty]
→ create sqs-queue:orders aws/sqs/Queue
… create sqs-queue:orders aws/sqs/Queue
✓ create sqs-queue:orders aws/sqs/Queue
```

```json [json]
{"version":1,"level":"info","event":"reconciler.deploy.decision","resourceId":"sqs-queue:orders","resourceType":"aws/sqs/Queue","decision":"create"}
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"create","status":"start","resourceId":"sqs-queue:orders","resourceType":"aws/sqs/Queue"}
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"create","status":"success","resourceId":"sqs-queue:orders","resourceType":"aws/sqs/Queue"}
```

::

Warnings such as failed provider loads, repeated creates, invalid read values, or missing orphan providers are written to `stderr` prefixed with `! `. In `--json` mode, banners also go to `stderr`.

## Stateless deploys

When `notation.App` sets `stateless: true`, `notation deploy --live` runs each stateless driver directly without a state store or stage lock:

```sh [Terminal]
notation deploy --stage prod --live
```

Blood deploys built-in files, credentials, KV namespaces and values, Workers and their `workers.dev` routes directly. JavaScript builds, inspection of external module exports and installed TypeScript drivers still need Node.js.

Give each Worker an explicit `identity` with a name and owner. Deploy checks the owner tag before changing an existing Worker. It refuses split traffic and waits for the newest upload to serve all traffic. On a retry after interruption, deploy waits at least 20 seconds before treating an existing Worker as empty. If a published version already matches, deploy can finish the route without publishing again.

Stateless deploys have these limits.

- **No state store or lock** – Deploy writes no SQLite database and takes no stage hold. Run only one deploy at a time against the same targets.
- **Removed resources stay live** – Removing a declaration from code does not delete the resource at the provider.
- **Unsupported flags** – Passing `--replace`, `--override-loss-protection`, `--credential`, `--no-drift-detection`, or `--concurrency` exits with usage error code `2`.

## Exit codes

`notation deploy` exits with one of three status codes:

| Code | Meaning |
| :--- | :--- |
| `0` | All planned changes applied cleanly |
| `1` | Compilation, validation, credential, lock, missing `@<hash>`, or provider failure |
| `2` | Usage error such as unknown command, invalid flag syntax, or incompatible flags |
