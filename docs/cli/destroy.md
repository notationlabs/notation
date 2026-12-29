# notation destroy

`notation destroy` deletes every resource that Notation created in a stage, and the data in them. If a destroy stops partway, run it again to delete the rest.

## Usage

Name the stage to delete:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

`destroy` lists what it deletes, with the resources that lose data last, and then asks:

```text [Terminal]
Destroying orders:dev
AWS 123456789012, eu-west-1

- aws:sqs-mapping:orders:worker
- aws:lambda:worker
- aws:lambda:worker:role

With data loss:

- aws:lambda:worker:log-group  and its logs
- aws:sqs-queue:orders  and its messages

? Destroy orders:dev and delete the data in 2 resources?
  ○ Yes / ● No
```

> [!CAUTION]
> **Check the stage and the account before you say yes**
>
> Without `--stage`, `destroy` deletes `defaultStage`. The loss protection that classes have against a replace doesn't stop a destroy, so it also deletes protected resources such as Durable Objects.

`destroy` never deletes your state store, and there is no command that does. `destroy` doesn't work with `state: false`, because those deployments don't save what they create.

## Approving a destroy without a terminal

In CI, or when a coding agent runs it, `destroy` can't ask. It stops with the exit code `3`, changes nothing, and prints a command that approves exactly this list:

```text [stderr]
✗ This destroy needs approval
  Nothing was changed

To approve the data loss, run:
  notation destroy --stage dev --approve 91b04e2d
```

The code stops working if the list changes. Scripts that may delete everything, such as one that removes the stage of a closed pull request, can pass `--yes` instead:

```sh [Terminal]
@pm.run("notation", "destroy --stage pr-12 --yes")
```

## Options

| Flag | Purpose |
| :--- | :--- |
| `--stage <stage>` | Uses a specific stage instead of `defaultStage` |
| `--config <path>` | Loads a specific config file instead of the nearest `notation.config.ts` |
| `--approve <code>` | Approves the list that an earlier destroy printed |
| `--yes` | Destroys without asking, for scripts that run unattended |
| `--json` | Prints one JSON event on each line |
| `--concurrency <count>` | Sets how many resources destroy deletes at once (default `10`) |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

## JSON output

With `--json`, `destroy` prints the same events as [`notation deploy`](./deploy.md#json-output). `reconciler.run.finished` is the last event of a run. If the destroy needs approval, the only event is `approval.required`:

```json [stdout (NDJSON)]
{"version":1,"event":"approval.required","workflow":"destroy","deploymentId":"orders:dev","code":"91b04e2d","command":"notation destroy --stage dev --approve 91b04e2d","deletes":[{"id":"aws:sqs-queue:orders","type":"aws/sqs/Queue","decision":"delete-orphan","data":"messages"}]}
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

| Code | Meaning |
| :--- | :--- |
| `0` | The stage is empty |
| `1` | The destroy failed, and may have deleted something |
| `2` | The destroy stopped before it deleted anything |
| `3` | The destroy needs approval, and deleted nothing |
