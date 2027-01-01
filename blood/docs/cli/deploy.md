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

```text [Terminal]
? Connect to the state store orders-state, or create it if it's missing?
  ○ Yes / ● No
```

Commit the URL written to `main.blood` so later commands connect directly. App deploys never upgrade an existing store Worker – run [`notation state deploy --live`](./state-deploy.md) to upgrade the store runtime.

```text [Terminal]
Deploying orders:prod
AWS 123456789012, eu-west-1

~ aws:sqs-queue:orders  0.3s
+ aws:sqs-queue:invoices  1.2s

✓ Deployed orders:prod in 1.6s
  + 1 resource created
  ~ 1 resource updated
  · 6 resources unchanged

aws:api:orders:stage: https://a1b2c3.execute-api.eu-west-1.amazonaws.com
```

A row appears for each resource that changes, with the time that the change took. The symbols are the same as in [`notation plan`](./plan.md#usage). The output ends with the result and the public URLs of your app. Add `--verbose` to also print the resources that don't change.

## Approving data loss

`deploy` starts straight away, unless it would delete data. A queue that you remove from your code still has messages, for example. `deploy` then lists the changes and asks:

```text [Terminal]
Deploying orders:prod
AWS 123456789012, eu-west-1

~ aws:sqs-queue:orders
  ························
  - VisibilityTimeout: 30
  + VisibilityTimeout: 60
  ························

With data loss:

- aws:sqs-queue:refunds  and its messages

? Deploy orders:prod and delete the messages in aws:sqs-queue:refunds?
  ○ Yes / ● No
```

Switch between Yes and No with the arrow keys, Tab, `y` or `n`, and press Enter.

In CI, or when a coding agent runs it, `deploy` can't ask. It stops with the exit code `3`, changes nothing, and prints a command that approves exactly this list:

```text [stderr]
✗ This deploy needs approval
  Nothing was changed

To approve the data loss, run:
  notation deploy --stage prod --live --approve 3f9a1c07
```

The code stops working if the list of deletes changes, for example because someone else deploys. `deploy` also makes the list again after it has the lock, and stops before the first change if the list is different from the one that was approved.

`--yes` approves any data loss without showing it to you first. Use it only in scripts that may delete data. It doesn't allow a change that the class of a resource refuses (see [Loss protection](#loss-protection)).

Some replaces only turn out to be necessary during the deploy, for example when someone changed a resource outside Notation. If such a replace would lose data, `deploy` leaves the resource as it is, finishes the other changes, and exits with `1`. It prints the command that approves the replace.

## Options

| Flag | Purpose |
| :--- | :--- |
| `--stage <stage>` | Uses a specific stage instead of `default_stage` |
| `--config <path>` | Selects `package.blood` or a TypeScript config |
| `--approve <code>` | Approves the data loss that an earlier deploy listed |
| `--yes` | Approves any data loss, for scripts that run unattended |
| `--verbose` | Also prints the resources that don't change |
| `--engine <name>` | Runs the `blood` engine by default. Use `typescript` with `--live` to delegate to `@notation/cli` |
| `--live` | Uses the configured state store instead of the local preview |
| `--json` | Prints one JSON event on each line |
| `--pretty` | Indents each event with `--json`. On its own, leaves text output unchanged |
| `--no-compile` | Uses the existing build under `.notation/build` with `--live` |
| `--no-drift-detection` | Doesn't look for changes made outside Notation |
| `--replace <id>@<hash>` | Replaces a resource whose code hasn't changed |
| `--override-loss-protection <id>` | Allows a replace that the resource's class refuses |
| `--credential <id>.<credential>@<hash>=<var>` | Takes a credential from the environment variable `<var>` |
| `--concurrency <count>` | Sets how many resources deploy changes at once (default `10`) |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

[CLI Flags](../reference/cli-flags.md) has the exact syntax.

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
notation plan --stage prod --live --replace aws:sqs-queue:orders
```

Copy the `notation deploy` command printed at the bottom of the plan, which includes the resolved `@<hash>`:

```sh [Terminal]
notation deploy --stage prod --live --replace aws:sqs-queue:orders@3c1f9a02
```

Deploy rejects `--replace` when the resource is missing from state, has been removed from code, is a credential source, has an unfinished create from an earlier crash, or lacks the 8-character `@<hash>`. For an unfinished create, run `deploy --live` without `--replace` first to finish recovery.

### Replacement order

Whether triggered by `--replace` or an immutable parameter change, Deploy replaces resources in one of two orders:

- **Create-first** – Creates the replacement first, updates dependents, and deletes the retired instance at the end of the deploy.
- **Delete-first** – Deletes blocking dependents and the current instance before creating the replacement.

A generated physical name lets Notation create the replacement first, even with `--replace`. For a type without a generated name, `create_first` allows creation first only when a parameter forces the replacement. For example, changing a KV key creates the new key first. Forcing replacement at the same key deletes the old value first, even if you also edit the value.

**Check access to credentials before replacing a resource.** An update can reuse an unchanged binding. A new instance needs its value again. The same applies to each dependent that Notation must delete and recreate. See [Credentials for replacements](../core/secrets.md#credentials-for-replacements).

### Loss protection

Protected resources block replacements that would destroy stored data, including `VectorizeIndex`, `VectorizeMetadataIndex`, `Workflow`, `ArtifactsRepository`, `ArtifactsNamespace`, `Tunnel`, `TunnelVirtualNetwork`, and `RulesList`.

Pass `--override-loss-protection <id>` together with `--replace <id>@<hash>` to allow the replacement. You still need to approve the data loss:

```sh [Terminal]
notation deploy --stage prod --live --replace cloudflare:r2-bucket:uploads@7b1e52c0 --override-loss-protection cloudflare:r2-bucket:uploads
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

## When something goes wrong

A resource that takes more than 15 seconds says what it waits for:

```text [Terminal]
! aws:lambda:worker  creating, 21s
  Waiting for: Lambda to accept the role
  AWS: The role defined for the function cannot be assumed by Lambda.
  Check: lambda.amazonaws.com can assume the role
```

If a change fails, its row has the answer of the provider, the call that failed, and the source location when available. Resources that don't need the failed one still get deployed:

```text [Terminal]
✗ aws:sqs-queue:invoices  create failed, 0.4s
  AWS: User: arn:aws:iam::123456789012:user/dev is not authorized to perform: sqs:CreateQueue
  Request: CreateQueueCommand, status 403, AccessDeniedException

✗ Failed to deploy orders:prod after 1.1s
  ✗ 1 resource failed
  · 7 resources unchanged

Fix the error, then run:
  notation deploy --stage prod --live
```

## JSON output

With `--json`, `deploy` prints one event on each line. `reconciler.resource.finished` says what happened to a resource, and `reconciler.run.finished` is always the last event of a run:

```json [stdout (NDJSON)]
{"version":1,"at":"2026-12-01T12:00:01.200Z","level":"info","event":"reconciler.resource.finished","resourceId":"aws:sqs-queue:invoices","resourceType":"aws/sqs/Queue","durationMs":1200,"action":"create","outcome":"created"}
```

If the deploy needs approval, it doesn't start a run. The only event is then `approval.required`, with the resources that would lose data and the command that approves it. [CLI Flags](../reference/cli-flags.md#ndjson-event-types) lists all of the events.

## Stateless deploys

When `notation.App` sets `stateless: true`, `notation deploy --live` runs each stateless driver directly without a state store or stage lock:

```sh [Terminal]
notation deploy --stage prod --live
```

The Blood engine supports files, bundles, credential sources and writers, KV namespaces and string values, [Workers](../providers/cloudflare/workers.md#stateless-workers) and their `workers.dev` routes. See [when Node.js is needed](./overview.md#nodejs-companion-features).

Run a single writer per destination. Removing a declaration leaves the resource in place. See [stateless mode](../reference/project-config.md#stateless-mode) for supported commands and flags.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Everything is deployed |
| `1` | The deploy failed, and may have changed something. This includes a deploy that created the state store before it stopped |
| `2` | The deploy stopped before it changed anything |
| `3` | The deploy needs approval, and changed nothing |
