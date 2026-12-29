# notation deploy

`notation deploy` compiles your project, checks live drift, and creates, updates and deletes cloud resources to match your code. If a deploy stops partway, running it again skips the resources that finished.

## Usage

Run `notation deploy` in your project root to deploy `defaultStage`, or pass `--stage` to target another stage:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

On the first deploy, Notation looks up the [state store](../core/state.md#remote-state-managed-cloudflare-store) by name and creates it if missing. Run only one deploy at a time during setup. Commit the URL that Notation adds to `notation.config.ts` so later deploys connect directly.

For shared state, [upgrade the coordinator](./state-deploy.md#upgrade-the-runtime) before your first plan or deploy with this release.

For the app deployment, `deploy` resolves `<app>:<stage>`, builds into `dist/`, and prints the execution ID before changing app resources:

```text [Terminal]
Compiling infrastructure /project/infra/api.ts
Compiling runtime modules
Deploying orders-app:prod
Execution ID 9f3c7e1a-4b2d-4c8e-a105-7d2e4f1a8b30
→ create sqs-queue:orders aws/sqs/Queue
… create sqs-queue:orders aws/sqs/Queue
✓ create sqs-queue:orders aws/sqs/Queue
→ create lambda:create-order aws/lambda/LambdaFunction
… create lambda:create-order aws/lambda/LambdaFunction
✓ create lambda:create-order aws/lambda/LambdaFunction
```

Before modifying stateful app resources, `deploy` acquires an exclusive hold on `<app>:<stage>` and waits with a warning if another execution holds it. The deploy process renews the lease while it runs (see [Deployment holds](../core/recovery.md#deployment-holds)).

`deploy` doesn't ask before it deletes. If you removed a resource from code, `deploy` [deletes it and its data](../core/resources.md#logical-identity). Run [`notation plan`](./plan.md) first to see what it deletes.

## Options

`notation deploy` accepts project, output, and override flags (see [CLI Flags](../reference/cli-flags.md) for syntax and validation rules):

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Loads a specific config file instead of the nearest `notation.config.ts` |
| `--stage <stage>` | Targets a specific stage instead of `defaultStage` |
| `--json` | Emits versioned NDJSON events on `stdout` |
| `--pretty` | Forces readable terminal lines |
| `--no-compile` | Deploys the existing build in `dist/` without recompiling |
| `--no-drift-detection` | Skips live `read` drift checks for unchanged resources |
| `--replace <id>@<hash>` | Forces replacement of a recorded resource |
| `--override-loss-protection <id>` | Bypasses class-level `rejectChange` guards for a replaced resource |
| `--credential <id>.<credential>@<hash>=<var>` | Supplies a non-rotatable credential from an environment variable |
| `--concurrency <count>` | Sets how many resources deploy changes at once (default `10`) |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

## Skipping compilation

Pass `--no-compile` to deploy an existing build in `dist/` without recompiling, such as after running [`notation compile`](./compile.md) in CI:

```sh [Terminal]
@pm.run("notation", "compile --config infra.config.ts")
@pm.run("notation", "deploy --config infra.config.ts --stage prod --no-compile")
```

## Skipping drift detection

Pass `--no-drift-detection` to skip live `read` calls for resources whose desired parameters match persisted state while still creating new resources, applying parameter updates, and resolving credential sources:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod --no-drift-detection")
```

## Interrupted deploys

If a deploy stops partway, run the same command again:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

The new deploy skips the resources that the old one finished, and takes over a create that was cut off when it can [identify the resource](../core/recovery.md#unfinished-creates). How soon it starts depends on how the old deploy stopped:

| How the deploy stopped | When a re-run starts |
| :--- | :--- |
| Ctrl-C (`SIGINT`) or `SIGTERM` | At once, because the process releases the hold before it exits |
| Crash (`SIGKILL`, power loss, out of memory) | Within 60 seconds, when the old deploy's lease on the hold expires |
| Failed with an error | At once, after you fix the cause |

A cloud call that was in flight when you pressed Ctrl-C is cut off, as in a crash, and the re-run recovers it from state. See [Recovery](../core/recovery.md) for details.

## Forced replacements

Use `--replace <id>@<hash>` to recreate a recorded resource even when its parameters are unchanged. Requiring the 8-character hex stage `@<hash>` prevents running a staging replacement command against production.

First run [`notation plan`](./plan.md) with `--replace <id>` to inspect the impact and print the deploy command with the stage hash. Use the full resource ID, which `plan` and the [dashboard](./dashboard.md) show. For example, `queue({ id: "orders" })` has the ID `sqs-queue:orders`.

```sh [Terminal]
@pm.run("notation", "plan --stage prod --replace sqs-queue:orders")
```

Copy the printed deploy command with `@<hash>` to execute the replacement:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod --replace sqs-queue:orders@3c1f9a02")
```

`deploy` rejects `--replace` when the resource is missing from code or state, has an unfinished create from an earlier crash, or is a credential source. Run `deploy` without `--replace` first to recover an unfinished create.

### Replacement order

Whether triggered by `--replace` or an immutable parameter change, `deploy` executes replacements in one of two orders:

- **Create-first** – Creates the replacement first, updates dependents, and deletes the old instance at the end of the deploy.
- **Delete-first** – Deletes blocking dependents and the existing resource before creating the replacement.

A generated physical name lets Notation create the replacement first, even with `--replace`. For a type without a generated name, `replaceCreatesFirst` allows creation first only when a parameter forces the replacement. For example, changing a KV key creates the new key first. Forcing replacement at the same key deletes the old value first, even if you also edit the value.

**Check access to credentials before replacing a resource.** An update can reuse an unchanged binding. A new instance needs its value again. The same applies to each dependent that Notation must delete and recreate. See [Credentials for replacements](../core/secrets.md#credentials-for-replacements).

### Loss protection

Resources can define `rejectChange` to guard against destructive replacements.

Pass `--override-loss-protection <id>` with `--replace <id>@<hash>` to bypass that guard:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod --replace uploads@7b1e52c0 --override-loss-protection uploads")
```

`--override-loss-protection` requires `--replace` for the same `<id>` and does not bypass parameter-level `rejectReplace` guards.

## Credential handling

`notation deploy` never prompts for app credential values or writes them to state. When creating a managed store, Notation can initialise a missing [state token](../core/state.md#remote-state-state-token) in the writable secret configured for that store.

Depending on the producer resource, credentials resolve in one of three ways:

| Producer | Behaviour |
| :--- | :--- |
| Credential source | Reloads values on demand and updates consumers when the revision changes |
| Rotatable credential | Mints a new version automatically when a value is not in memory |
| Non-rotatable credential | Yields a value only at creation and throws `UnobtainableCredentialError` if needed again |

When a non-rotatable credential cannot be obtained, `deploy` prints `UnobtainableCredentialError` with `--credential` and `--replace` commands:

```text [stderr]
`api-gateway` takes `webhook-app.signingSecret`, and the deploy run that received its value has ended. Notation does not store the value, and `custom/webhook-app` has no operation that issues another.

  Issue a new value of `signingSecret` at the provider of `custom/webhook-app`. Then set the environment variable `WEBHOOK_APP_SIGNING_SECRET` to the value, and pass it:
    notation deploy --stage prod --credential webhook-app.signingSecret@5d2e8b17=WEBHOOK_APP_SIGNING_SECRET

  Or replace `webhook-app`. Deploy deletes `webhook-app` and creates it again with a new value, so whatever exists only in the old `webhook-app` is lost:
    notation deploy --stage prod --replace webhook-app@5d2e8b17
```

### Passing credentials

To supply a manually rotated secret without replacing its producer, export it in an environment variable and pass `--credential <id>.<credential>@<hash>=<variable>`:

```sh [Terminal]
export WEBHOOK_APP_SIGNING_SECRET="whsec_..."
@pm.run("notation", "deploy --stage prod --credential webhook-app.signingSecret@5d2e8b17=WEBHOOK_APP_SIGNING_SECRET")
```

Passing a variable name keeps credentials out of shell history and process arguments. `--credential` requires `@<hash>` and a non-empty environment variable, and cannot target credential sources, rotatable credentials, uncreated resources, or resources targeted by `--replace`.

## Output formats

By default, `deploy` renders pretty terminal lines on a TTY or in CI and switches to `"version": 1` NDJSON events when piped outside CI.

Compare how the same deploy events appear in `pretty` mode and `json` mode:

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

## Stateless deploys

When `notation.config.ts` sets `state: false`, `notation deploy` compiles your project, evaluates the graph in `"stateless"` mode, and runs each stateless driver directly against live provider state:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

Stateless deploys differ from stateful deploys:

- **No state store or execution ID** – `deploy` creates no `.notation/workflows.db`, leaves any existing database untouched, and takes no lock. Run one deploy at a time against the same resources.
- **Removed resources stay live** – Removing a resource from code does not delete it at the provider.
- **Unsupported flags** – `--replace`, `--override-loss-protection`, `--credential`, `--no-drift-detection`, and `--concurrency` exit with an error. `--no-compile`, `--stage`, `--config`, `--json`, and `--pretty` remain supported.
- **Event stream** – In `--json` mode, each resource emits a `reconciler.deploy.decision` event (`"create"`, `"update"`, or `"noop"`).

## Exit codes

`notation deploy` exits with `0` when every change is applied and `1` on compilation, validation, credential, hold, or provider errors.
