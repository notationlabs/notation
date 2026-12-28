# Recovery

When a stateful deploy or destroy stops partway, run the same command again. Notation keeps resource records and the deployment hold in the [configured store](./state.md), so the new run skips finished resources, takes over interrupted creates, and waits for a crashed run's hold to expire. This page also covers forced replacements and credentials that Notation can't obtain again.

## Re-running an interrupted run

[`notation deploy`](../cli/deploy.md) and [`notation destroy`](../cli/destroy.md) print an execution ID before they call any cloud API:

```txt [Terminal]
Deploying orders:prod
Execution ID 7f3e9b1a-4c2d-4a8e-9b1c-2d5e6f7a8b9c
```

The execution ID names the run in log lines and in the deployment hold. You don't pass it back: if the run stops, run the same command again, and the new run gets a new execution ID.

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

The new run reads state, not the old run's checkpoints:

| What the old run left | What the new run does |
| :--- | :--- |
| Resources that finished | Reads their state records and skips them when they match the code |
| A create that was in progress | Reads the saved physical name and takes over the live resource (see [Unfinished creates](#unfinished-creates)) |
| Credentials | Reloads credential sources, and rotates rotatable credentials if a consumer needs them, because plaintext secrets are only kept in memory |
| The deployment hold | Takes it at once after Ctrl-C, or within 60 seconds after a crash (see [Deployment holds](#deployment-holds)) |

A run that failed with an error is re-run the same way, after you fix the cause.

## Unfinished creates

Before Notation sends a `create` call, it saves a `creating` record with the params and any generated physical name. If the run stops before it records what the provider made, the next run starts from that record:

1. `notation plan` flags the unfinished create for inspection.
2. `notation deploy` looks for the resource that the earlier create may have made. If it finds one, it takes that resource over into state; if not, it creates the resource.

How deploy looks depends on where the resource's key comes from:

| Key | How deploy looks | Example |
| :--- | :--- | :--- |
| A param, such as a name | Reads the resource at that key | `LambdaIamRole`, keyed by `RoleName` |
| Assigned by the provider, and the class has a `find` | Calls `find`, which matches on something unique that deploy chose, such as a name | `Api`, found by its `Name` |
| Assigned by the provider, and the class has no `find` | Can't look. Creates the resource again, with a warning | `LambdaIntegration`, `AccountToken`, `AccessPolicy` |

`D1Database`, `DNSRecord`, `KVNamespace`, `Queue` of `@notation/cloudflare`, `QueueConsumer` and `WorkersRoute` don't create a second resource. Their create fails when the record, the title, the name, the queue's consumer or the pattern already exists. If the earlier create made it, delete it at Cloudflare and deploy again. `notation destroy` can't delete it, because its ID was never saved.

**The other classes in the last row can leave a stray resource.** If the earlier create did make the resource, nothing records it, and deploy can't find it again. Deploy prints a warning when it creates such a resource again:

```txt [Terminal]
! creating token cloudflare/tokens/AccountToken again: an earlier create of it did not finish, and deploy can't look up what it made. If it made one, that one has no record, so find it at the provider and delete it by hand
```

The warning is also emitted as the event `reconciler.create.repeated`. Check the provider's console for a second resource of that type, and delete the one that state does not name.

Any retired instances left behind by an interrupted create-first replacement appear as `delete-retired` in `plan` and retry automatically on the next `deploy`. If a resource was created without saving a required output, the next `deploy` backfills it via `read` (or prompts you to recreate it with `--replace` when `read` is unsupported).

## Upgrading Notation after an interrupted run

A run that a newer version of Notation starts is a new run, like any other: it reads state, not the old run's checkpoints, so the tables above apply to it.

One case is specific to an upgrade from a version before 0.33. Those versions saved the key that the provider assigned only after the resource was read back. If such a version stopped between the create and that read, the `creating` record has no key. For a class that has a `find`, the new run finds the resource. For a class without one, the new run creates it again and prints the warning from [Unfinished creates](#unfinished-creates).

## Deployment holds

Before it changes any resource, each `deploy` and `destroy` takes an exclusive hold on `<app>:<stage>`. The hold is a lease: the hold record names the holding execution and the time its lease ends.

- **While the run is going**, its process renews the lease every 15 seconds, extending it to 60 seconds from now.
- **When the run completes or fails**, it clears the hold.
- **On Ctrl-C** (`SIGINT` or `SIGTERM`), the process clears the hold and then exits, so a re-run starts at once.
- **On a crash** (`SIGKILL`, power loss, out of memory), the renewals stop and the lease expires within 60 seconds.

A second run on the same stage waits while another execution holds it, and prints the holder once:

```txt [Terminal]
! waiting for execution 7f3e9b1a-4c2d-4a8e-9b1c-2d5e6f7a8b9c to finish
```

The waiting run takes the hold when the holder clears it, or when the lease that it read expires without a renewal. A live holder keeps renewing, so the waiting run waits for as long as the holder runs. Nothing needs to be cleared by hand.

### A run that loses its hold

A process can stop renewing without dying, for example when a laptop sleeps in the middle of a deploy. If its lease expires and another run takes the hold, the first run must not change resources that the second run has already deployed. So before each step inside the hold, the run checks its lease:

1. If the lease it last wrote has not expired, the step runs.
2. If the lease has expired but the hold record still names this execution, the run renews the lease and the step runs.
3. Otherwise the run fails with `DeploymentHoldLostError`, and leaves the hold to the other execution.

This also applies when the other run has already finished and cleared the hold: a run never takes back a hold that it lost, because it would apply the config it loaded before the other run's deploy. Run the command again to deploy from current state.

A cloud call that was already in flight when the lease was lost still completes. The run fails before its next step.

## Forced replacements

Use `--replace <id>@<hash>` to force replacement of an unchanged resource, adding `--override-loss-protection <id>` if the resource is guarded by `rejectChange`. The 8-character instance hash prevents a command from targeting the wrong resource instance.

Run [`notation plan`](../cli/plan.md) without `@<hash>` first to inspect the change and print the ready-to-run `deploy` command with the resolved hash:

::code-group

```sh [AWS]
@pm.run("notation", "plan --stage prod --replace aws:sqs-queue:orders")
@pm.run("notation", "deploy --stage prod --replace aws:sqs-queue:orders@3a7f9c12")
```

```sh [Cloudflare (protected resource)]
@pm.run("notation", "plan --stage prod --replace cloudflare:kv-namespace:cache")
@pm.run("notation", "deploy --stage prod --replace cloudflare:kv-namespace:cache@8e4d1b20 --override-loss-protection cloudflare:kv-namespace:cache")
```

::

## Manual credentials

When a non-rotatable minted credential is needed by a consumer in a new deploy process, `plan` and `deploy` fail with `UnobtainableCredentialError` and print recovery options.

Pass a replacement value via an environment variable using `--credential <id>.<credential>=<ENV_VAR>` with `plan`, then export the secret and apply with the resolved `@<hash>`:

::code-group

```sh [Preview with plan]
@pm.run("notation", "plan --stage prod --credential webhook-key.secret=WEBHOOK_KEY_SECRET")
```

```sh [Apply with deploy]
export WEBHOOK_KEY_SECRET="whsec_newly_issued_value"
@pm.run("notation", "deploy --stage prod --credential webhook-key.secret@7b1e52c0=WEBHOOK_KEY_SECRET")
```

::

You can also pass `--replace <id>@<hash>` on the credential-minting resource instead of `--credential` to re-mint a fresh secret and update consumers.
