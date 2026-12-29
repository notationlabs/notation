# notation destroy

`notation destroy` removes all Notation-managed cloud resources in a stage in reverse dependency order and deletes their state records. If a destroy stops partway, running it again deletes the resources that are left.

## Usage

> [!CAUTION]
> **`destroy` deletes the stage without asking**
>
> It deletes the stage's resources and the data in them, including KV namespaces and protected Durable Objects. Without `--stage`, it deletes `defaultStage`.

Name the stage to delete:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

Pass `--config` to target a project in another folder:

```sh [Terminal]
@pm.run("notation", "destroy --config apps/orders/notation.config.ts --stage staging")
```

Before deleting resources, `destroy` compiles your entry file and evaluates the graph without declaration checks so validation errors never block teardown.

It then prints `<app>:<stage>` and an execution UUID:

```text [Terminal]
Compiling infrastructure /project/infra/orders.ts
Compiling runtime modules
Destroying orders:dev

Execution ID 7f3e9b1a-4c2d-4a8e-9b1c-2d5e6f7a8b9c
… delete lambda:create-order:role-policy aws/lambda/LambdaRolePolicy
✓ delete lambda:create-order:role-policy aws/lambda/LambdaRolePolicy
… delete lambda:create-order aws/lambda/LambdaFunction
✓ delete lambda:create-order aws/lambda/LambdaFunction
… delete sqs-queue:orders aws/sqs/Queue
✓ delete sqs-queue:orders aws/sqs/Queue
```

Unlike [`notation deploy`](./deploy.md), `notation destroy` always compiles first and skips the loss-protection checks of resources (`rejectChange` and `rejectReplace`).

`destroy` uses the store URL in `notation.config.ts` and your [state token](../core/state.md#remote-state-state-token) to look up the stage's resource IDs. **Destroying an app never deletes its state store.** There is no `notation state destroy` command. `destroy` rejects `state: false` because stateless deployments don't record resource IDs.

## Options

`notation destroy` accepts project and output flags (see [CLI Flags](../reference/cli-flags.md) for syntax and validation rules):

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Loads a specific config file instead of the nearest `notation.config.ts` |
| `--stage <stage>` | Targets a specific stage instead of `defaultStage` |
| `--json` | Emits versioned NDJSON events on `stdout` |
| `--pretty` | Forces readable terminal lines |
| `--concurrency <count>` | Sets how many resources destroy deletes at once (default `10`) |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

If neither `--stage` nor `defaultStage` is set, the command exits with an error before compiling or acquiring a stage hold.

## JSON output

In JSON mode, `destroy` emits `"version": 1` NDJSON events to `stdout` and sends banners to `stderr`.

Stream structured deletion events in CI or scripts with `--json`:

```sh [Terminal]
./node_modules/.bin/notation destroy --stage dev --json
```

Each line on `stdout` represents one reconciler event:

```json [stdout (NDJSON)]
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"delete","status":"start","resourceId":"lambda:create-order","resourceType":"aws/lambda/LambdaFunction"}
{"version":1,"level":"info","event":"reconciler.operation.lifecycle","operation":"delete","status":"success","resourceId":"lambda:create-order","resourceType":"aws/lambda/LambdaFunction"}
```

## Deletion order

`destroy` acquires an exclusive hold on `<app>:<stage>` and deletes orphans first, then declared resources in reverse dependency order. `destroy` also deletes any retired instances from earlier replacements before deleting the active resource.

If you switch back to deploy after an [interrupted delete](../core/recovery.md#interrupted-deletes), Notation can recreate resources that are still in your code. To finish removing the stage, rerun destroy against the same store.

## Interrupted creates

If an earlier deploy crashed mid-create, `destroy` checks whether the remote resource exists before cleaning up state. If the provider confirms absence or Notation cannot recover the key, destroy removes the record. For an unknown key, check the provider for an untracked resource before assuming cleanup is complete.

## Dependency cycles

Resources inside a dependency cycle tear down in reverse deploy order so cross-references detach cleanly during teardown.

## Unregistered resource types

If an orphaned resource's provider package or type cannot be loaded, `destroy` logs a warning and preserves that record and its dependencies. Credential source records are removed without warnings.

## Provider delete behaviour

Most resources execute their provider delete APIs directly, with these exceptions:

| Resource type | Behaviour |
| :--- | :--- |
| `aws/eventBridge/DefaultEventBus` | Removes the state record and leaves the default bus intact |
| `cloudflare/secrets-store/SecretsStore` | Removes the store's state record and deletes individual `SecretsStoreSecret` resources in Cloudflare |
| `cloudflare/containers/ContainerImage` | Removes the state record and keeps pushed registry tags intact |
| `cloudflare/workers/WorkerScript` | Fails deletion if external Workers or Pages projects still bind to it |
| `cloudflare/r2/R2Bucket` | Fails deletion if objects remain in the bucket |
| `cloudflare/r2/R2Catalog` | Fails deletion if the catalog has namespaces or tables |

## Interrupted destroys

If `notation destroy` stops partway, run the same command again:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

The new destroy deletes the resources whose state records are left. After Ctrl-C (`SIGINT`) or `SIGTERM`, the process releases the stage hold before it exits, so the re-run starts at once. After a crash, the re-run waits up to 60 seconds for the old run's lease on the hold to expire. If the destroy failed with an error, fix the blocker and run it again. See [Recovery](../core/recovery.md) for details.

## Exit codes

`notation destroy` exits with `0` when all tracked resources and state records are removed and `1` on compilation, admission, credential, or provider errors.
