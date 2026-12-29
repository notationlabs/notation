# notation deploy

Notation Deploy compiles your project, checks live drift, and creates, updates, and deletes cloud resources to match your code. After an interruption, a stateful deploy plans again from the saved records. Check [unfinished creates](../core/recovery.md#unfinished-creates) before retrying.

## Usage

Always pass `--live` to manage real cloud infrastructure. Review the changes with [`notation plan`](./plan.md) first:

```sh [Terminal]
notation plan --stage prod --live
notation deploy --stage prod --live
```

Without `--live`, stateful Blood apps run a local dry preview against `.notation/fake/<app>--<stage>.json` without calling cloud APIs, and print `This made no cloud calls, and doesn't show changes to handler code. Add --live to use the real cloud.` at the end.

For an unpinned [managed store](../core/state.md#managed-cloudflare-store), `deploy --live` can create the Worker. In an interactive terminal outside CI, pretty mode asks for confirmation. Pin the printed URL in `SharedState`. Only [`state deploy --live`](./state-deploy.md#upgrade-the-runtime) upgrades the coordinator.

For a stateful app, Deploy builds function artifacts, acquires an exclusive hold on `<app>:<stage>`, and prints progress lines for each resource:

```text [Terminal]
Deploying orders-app:prod
→ create sqs-queue:orders aws/sqs/Queue
… create sqs-queue:orders aws/sqs/Queue
✓ create sqs-queue:orders aws/sqs/Queue
→ create lambda:create-order aws/lambda/LambdaFunction
… create lambda:create-order aws/lambda/LambdaFunction
✓ create lambda:create-order aws/lambda/LambdaFunction
```

After a successful stateful `deploy --live --pretty`, the Blood engine prints the public URL for each enabled `workers.dev` route.

**A stateful deploy deletes removed resources without prompting.** Removing a resource from code deletes the live resource and its data. Run `plan --live` first to review deletions.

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

Deploy still applies parameter changes, reads new resources to confirm required outputs and refreshes credential sources. It also finishes pending reads and checks [interrupted deletes](../core/recovery.md#interrupted-deletes). It can miss an out-of-band deletion until you enable drift detection again.

## Interrupted deploys

If a deploy stops partway through, run the same command again:

```sh [Terminal]
notation deploy --stage prod --live
```

If another run still owns the [deployment lock](../core/recovery.md#deployment-holds), the Blood engine exits with code `1`. After a crash, allow up to 60 seconds for the lease to expire. Check [unfinished creates](../core/recovery.md#unfinished-creates) before retrying.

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

A generated physical name lets Notation create the replacement first, even with `--replace`. For a type without a generated name, `create_first` allows creation first only when a parameter forces the replacement. For example, changing a KV key creates the new key first. Forcing replacement at the same key deletes the old value first, even if you also edit the value.

**Check access to credentials before replacing a resource.** An update can reuse an unchanged binding. A new instance needs its value again. The same applies to each dependent that Notation must delete and recreate. See [Credentials for replacements](../core/secrets.md#credentials-for-replacements).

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

In pretty mode, warnings start with `! ` on `stderr`. With `--json`, read warning events from `stdout`. Banners and build logs go to `stderr`.

## Stateless deploys

When `notation.App` sets `stateless: true`, `notation deploy --live` runs each stateless driver directly without a state store or stage lock:

```sh [Terminal]
notation deploy --stage prod --live
```

The Blood engine supports files, bundles, credential sources and writers, KV namespaces and string values, [Workers](../providers/cloudflare/workers.md#stateless-workers) and their `workers.dev` routes. See [when Node.js is needed](./overview.md#nodejs-companion-features).

Run a single writer per destination. Removing a declaration leaves the resource in place. See [stateless mode](../reference/project-config.md#stateless-mode) for supported commands and flags.

## Exit codes

See [CLI exit codes](../reference/cli-flags.md#exit-codes).
