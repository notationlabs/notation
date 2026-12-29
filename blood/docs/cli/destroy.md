# notation destroy

Notation Deploy provides `notation destroy` to remove all tracked resources in a stage in reverse deployment order and delete their state records. If a destroy stops partway through, running it again deletes the remaining resources.

**`notation destroy --live` deletes the stage without asking.** It removes every tracked resource and its stored data, including protected resources. Replacement loss protection applies only to `deploy`, not `destroy`. Without `--stage`, it targets `default_stage`.

## Usage

Name the stage explicitly when tearing down real infrastructure:

```sh [Terminal]
notation destroy --stage dev --live
```

Pass `--config` to target a project in another directory:

```sh [Terminal]
notation destroy --config apps/orders/package.blood --stage staging --live
```

Unlike TypeScript, the Blood CLI runs `destroy` in inspect mode without packaging handlers for Lambda or Workers first. It still compiles the app to find its resources, so fix any compile error before you destroy. It acquires an exclusive hold on `<app>:<stage>` and prints deletion progress:

```text [Terminal]
Destroying orders:dev

… delete lambda:create-order:role-policy aws/lambda/LambdaRolePolicy
✓ delete lambda:create-order:role-policy aws/lambda/LambdaRolePolicy
… delete lambda:create-order aws/lambda/LambdaFunction
✓ delete lambda:create-order aws/lambda/LambdaFunction
… delete sqs-queue:orders aws/sqs/Queue
✓ delete sqs-queue:orders aws/sqs/Queue
```

Without `--live`, Blood apps only clear local preview records in `.notation/fake/<app>--<stage>.json` without calling cloud APIs, and print `This made no cloud calls, and doesn't show changes to handler code. Add --live to use the real cloud.` at the end.

**Destroying an app never deletes its state store.** There is no `notation state destroy` command. Apps with `stateless: true` reject `destroy` because they do not record resource IDs.

## Options

`notation destroy` accepts project, engine, output, and concurrency flags. See [CLI flags](../reference/cli-flags.md) for validation rules.

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Selects `package.blood` or a TypeScript config file |
| `--stage <stage>` | Targets a specific stage instead of `default_stage` |
| `--live` | Deletes real cloud resources and updates live state |
| `--engine blood` | Uses the native Blood reconciler |
| `--engine typescript` | Delegates the live destroy to `@notation/cli` |
| `--json` | Emits versioned NDJSON events on `stdout` |
| `--pretty` | Forces readable terminal lines |
| `--concurrency <count>` | Sets the maximum number of concurrent deletions |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

`--concurrency` defaults to `10` and must be a whole number of at least `1`. `--engine` defaults to `blood`. If neither `--stage` nor `default_stage` is set, `destroy` exits with code `1`.

## JSON output

In `--json` mode, `destroy` writes `"version": 1` NDJSON events to `stdout` and banners to `stderr`. Invoke the native binary directly from `app/` to pipe events cleanly:

```sh [Terminal]
notation destroy --stage dev --live --json
```

Each line on `stdout` represents one reconciler event:

```json [stdout (NDJSON)]
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"delete","status":"start","resourceId":"lambda:create-order","resourceType":"aws/lambda/LambdaFunction"}
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"delete","status":"success","resourceId":"lambda:create-order","resourceType":"aws/lambda/LambdaFunction"}
```

## Deletion order

`destroy` acquires an exclusive hold on `<app>:<stage>` and deletes orphans first, then declared resources in reverse deployment order. Any retired instances left by earlier create-first replacements are deleted before the current instance of the same resource.

If you switch back to deploy after an [interrupted delete](../core/recovery.md#interrupted-deletes), Notation can recreate resources that are still in your code. To finish removing the stage, rerun destroy against the same store.

## Interrupted creates

If an earlier deploy stopped mid-create, `destroy` checks whether the remote resource exists when the provider supports lookup. If the provider confirms absence, `destroy` removes the record. If the key is unknown and no lookup can recover it, Blood reports a skipped delete and removes the record. Check the provider for an untracked resource before assuming cleanup is complete.

## Unregistered resource types

If an orphaned resource belongs to a provider class that cannot be loaded, `destroy` prints a warning starting with `! No provider to delete` and preserves both that record and its transitive dependencies in state. Credential source records are removed directly from state without calling a provider.

## Provider delete behavior

Most resources call their provider delete APIs directly, with these exceptions:

| Resource type | Behavior |
| :--- | :--- |
| `aws/eventBridge/DefaultEventBus` | Removes the state record and leaves the default bus intact |
| `cloudflare/secrets-store/SecretsStore` | Removes the state record without deleting the store container |
| `cloudflare/containers/ContainerImage` | Removes the state record and leaves pushed registry tags intact |
| `cloudflare/workers/WorkerScript` | Fails deletion if external Workers or Pages projects bind to it |
| `cloudflare/r2/R2Bucket` | Fails deletion if objects remain in the bucket |
| `cloudflare/r2/R2Catalog` | Fails deletion if the catalog has namespaces or tables |

Fix external references or empty buckets and catalogs before retrying `destroy`.

## Interrupted destroys

If `destroy` stops partway through, run the same command again:

```sh [Terminal]
notation destroy --stage dev --live
```

The new run deletes the resources whose state records remain. Press Ctrl-C once to stop new work. Blood lets running requests finish, saves their results and releases the hold. Pressing Ctrl-C again more than a second later forces an exit and can leave the hold until its lease expires. After a crash, wait up to 60 seconds for the hold lease to expire.

If a retired instance refuses deletion during `destroy`, Deploy still deletes the current instance, promotes the oldest surviving retired instance to current with a pending update for its updatable fields, and exits with code `1` so the next `destroy` can retry. See [Recovery](../core/recovery.md) for details.

## Exit codes

See [CLI exit codes](../reference/cli-flags.md#exit-codes).
