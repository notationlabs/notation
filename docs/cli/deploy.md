# notation deploy

`notation deploy` compares your code with what is deployed, and then creates, updates and deletes cloud resources to match your code. If a deploy stops partway, run it again to continue.

## Usage

Deploy a stage:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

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

On the first deploy, Notation looks for the [state store](../core/state.md#remote-state-managed-cloudflare-store) by name and creates it if it's missing. Run only one deploy at a time during setup. Commit the URL that Notation adds to `notation.config.ts`, so that later deploys connect to the store directly.

Deploying the app never upgrades the store. For shared state, [upgrade the coordinator](./state-deploy.md#upgrade-the-runtime) before your first plan or deploy with this release.

Two deploys of the same stage never run at the same time. The second one waits for the first (see [Deployment holds](../core/recovery.md#deployment-holds)).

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
  notation deploy --stage prod --approve 3f9a1c07
```

The code stops working if the list of deletes changes, for example because someone else deploys. `deploy` also makes the list again after it has the lock, and stops before the first change if the list is different from the one that was approved.

`--yes` approves any data loss without showing it to you first. Use it only in scripts that may delete data. It doesn't allow a change that the class of a resource refuses (see [Loss protection](#loss-protection)).

Some replaces only turn out to be necessary during the deploy, for example when someone changed a resource outside Notation. If such a replace would lose data, `deploy` leaves the resource as it is, finishes the other changes, and exits with `1`. It prints the command that approves the replace.

## Options

| Flag | Purpose |
| :--- | :--- |
| `--stage <stage>` | Uses a specific stage instead of `defaultStage` |
| `--config <path>` | Loads a specific config file instead of the nearest `notation.config.ts` |
| `--approve <code>` | Approves the data loss that an earlier deploy listed |
| `--yes` | Approves any data loss, for scripts that run unattended |
| `--verbose` | Also prints the resources that don't change |
| `--json` | Prints one JSON event on each line |
| `--no-compile` | Deploys the existing build in `dist/` |
| `--no-drift-detection` | Doesn't look for changes made outside Notation |
| `--replace <id>@<hash>` | Replaces a resource whose code hasn't changed |
| `--override-loss-protection <id>` | Allows a replace that the resource's class refuses |
| `--credential <id>.<credential>@<hash>=<var>` | Takes a credential from the environment variable `<var>` |
| `--concurrency <count>` | Sets how many resources deploy changes at once (default `10`) |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

[CLI Flags](../reference/cli-flags.md) has the exact syntax.

## Skipping compilation

Pass `--no-compile` to deploy an existing build in `dist/` without recompiling, such as after running [`notation compile`](./compile.md) in CI:

```sh [Terminal]
@pm.run("notation", "compile --config infra.config.ts")
@pm.run("notation", "deploy --config infra.config.ts --stage prod --no-compile")
```

## Skipping drift detection

Pass `--no-drift-detection` to skip the live `read` calls that look for changes made outside Notation. Deploy still creates new resources, updates changed ones and resolves credential sources. An update can then undo a change from outside without showing it in the plan:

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

First run [`notation plan`](./plan.md) with `--replace <id>` to inspect the impact and print the deploy command with the stage hash. Use the full resource ID, which `plan` and the [dashboard](./dashboard.md) show. For example, `queue({ id: "orders" })` has the ID `aws:sqs-queue:orders`.

```sh [Terminal]
@pm.run("notation", "plan --stage prod --replace aws:sqs-queue:orders")
```

Copy the printed deploy command with `@<hash>` to execute the replacement:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod --replace aws:sqs-queue:orders@3c1f9a02")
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
@pm.run("notation", "deploy --stage prod --replace cloudflare:r2-bucket:uploads@7b1e52c0 --override-loss-protection cloudflare:r2-bucket:uploads")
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

## When something goes wrong

A resource that takes more than 15 seconds says what it waits for:

```text [Terminal]
! aws:lambda:worker  creating, 21s
  Waiting for: Lambda to accept the role
  AWS: The role defined for the function cannot be assumed by Lambda.
  Check: lambda.amazonaws.com can assume the role
```

If a change fails, its row has the answer of the provider, the call that failed, and the line in your code that declares the resource. Resources that don't need the failed one still get deployed:

```text [Terminal]
✗ aws:sqs-queue:invoices  create failed, 0.4s
  AWS: User: arn:aws:iam::123456789012:user/dev is not authorized to perform: sqs:CreateQueue
  Request: CreateQueueCommand, status 403, AccessDeniedException
  Source: infra/orders.ts:14:29

✗ Failed to deploy orders:prod after 1.1s
  ✗ 1 resource failed
  · 7 resources unchanged

Fix the error, then run:
  notation deploy --stage prod
```

## JSON output

With `--json`, `deploy` prints one event on each line. `reconciler.resource.finished` says what happened to a resource, and `reconciler.run.finished` is always the last event of a run:

```json [stdout (NDJSON)]
{"version":1,"at":"2026-12-01T12:00:01.200Z","level":"info","event":"reconciler.resource.finished","resourceId":"aws:sqs-queue:invoices","resourceType":"aws/sqs/Queue","durationMs":1200,"action":"create","outcome":"created"}
```

If the deploy needs approval, it doesn't start a run. The only event is then `approval.required`, with the resources that would lose data and the command that approves it. [CLI Flags](../reference/cli-flags.md#ndjson-event-types) lists all of the events.

## Stateless deploys

When `notation.config.ts` sets `state: false`, `notation deploy` compiles your project, evaluates the graph in `"stateless"` mode, and runs each stateless driver directly against live provider state:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

Stateless deploys differ from stateful deploys:

- **No state store or execution ID** – `deploy` creates no `.notation/workflows.db`, leaves any existing database untouched, and takes no lock. Run one deploy at a time against the same resources.
- **Removed resources stay live** – Removing a resource from code does not delete it at the provider.
- **Unsupported flags** – `--replace`, `--override-loss-protection`, `--credential`, `--no-drift-detection`, and `--concurrency` exit with an error. The other flags still work.
- **No question** – Deploy never deletes a resource, so it never asks for approval.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Everything is deployed |
| `1` | The deploy failed, and may have changed something. This includes a deploy that created the state store before it stopped |
| `2` | The deploy stopped before it changed anything |
| `3` | The deploy needs approval, and changed nothing |
