# Recovery

When a stateful deploy or destroy stops partway, run the same command again. Notation keeps resource records and the deployment hold in the [configured store](./state.md), so the new run skips finished resources, checks interrupted creates, and waits for a crashed run's hold to expire. This page also covers forced replacements and credentials that Notation can't obtain again.

## Re-running an interrupted run

If [`notation deploy`](../cli/deploy.md) or [`notation destroy`](../cli/destroy.md) stops, run the same command again:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

The new run reads the saved resource records. You can also [switch engines](./moving-to-blood.md) if you keep the same store, app and stage.

| What the old run left | What the new run does |
| :--- | :--- |
| Resources that finished | Reads their state records and skips them when they match the code |
| A create that was in progress | Checks whether it can recover the live resource (see [Unfinished creates](#unfinished-creates)) |
| An interrupted update | Rechecks the fields sent to the provider and keeps both possible sets of dependencies until the outcome is known |
| An interrupted delete | Checks whether the instance still exists before reusing its outputs, if the provider supports reads |
| Credentials | Reloads credential sources, and rotates rotatable credentials if a consumer needs them, because plaintext secrets are only kept in memory |
| The deployment hold | Takes it at once after Ctrl-C, or within 60 seconds after a crash (see [Deployment holds](#deployment-holds)) |

A run that failed with an error is re-run the same way, after you fix the cause.

## Unfinished creates

Before Notation sends a `create` call, it saves a `creating` record with the params and any generated physical name. If the run stops before it records what the provider made, the next run starts from that record:

1. `notation plan` flags the unfinished create for inspection.
2. `notation deploy` tries to recover the earlier create. Most resources can take over an instance they find by name. Some require confirmation that Notation created it.

**If the resource requires a confirmed create**, a matching name alone cannot establish ownership. Deploy refuses to take over an existing instance and destroy refuses to delete it. Check the provider's records before retrying. Remove the instance only if you can confirm that this deployment created it and that deletion is safe. Once it is gone, rerun deploy or destroy. `Bucket`, `BucketPolicy`, `Schedule`, `Table` and `Topic` of `@notation/aws` work this way.

How deploy looks depends on where the resource's key comes from:

| Key | How deploy looks | Example |
| :--- | :--- | :--- |
| A param, such as a name | Reads the resource at that key | `LambdaIamRole`, keyed by `RoleName` |
| Assigned by the provider, and the class has a `find` | Calls `find`, which matches on something unique that deploy chose, such as a name | `Api`, found by its `Name` |
| Assigned by the provider, and the class has no `find` | Can't look. Creates the resource again, with a warning | `LambdaIntegration`, `AccountToken`, `AccessPolicy`, `FlagshipApp`, `GatewayList`, `TurnstileWidget`, `WebAnalyticsSite` with a `Host`, `AiGatewayPolicy`, `AiGatewayDataset`, `AiGatewayCustomProviderCost`, and the [Magic Transit](../providers/cloudflare/magic-transit.md) classes except `MagicTransitSiteNetflowConfig` |

`D1Database`, `DNSRecord`, `KVNamespace`, `PipelinesStream`, `Queue` of `@notation/cloudflare`, `QueueConsumer`, `QueuesEventSubscription`, `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute`, `RulesList`, `InfrastructureTarget`, `WorkersRoute`, `WebAnalyticsSite` with a `ZoneTag`, `AiGatewayCustomDomain`, `AiGatewayCustomProvider` and `AiGatewayModelAlias` don't create a second resource. Their create fails when the record, the title, the name, the queue's consumer, the subscription of the workflow or Worker, the address range, the IP address, the hostname, the pattern, the zone's site, the slug or the alias already exists. Check the account and the resource first. Remove it at Cloudflare and deploy again only if you can confirm the interrupted run created it and it is safe to remove. `notation destroy` can't delete it, because its ID was never saved.

**The other classes in the last row can leave a stray resource.** If the earlier create did make the resource, nothing records it, and deploy can't find it again. Deploy prints a warning when it creates such a resource again:

```txt [Terminal]
! creating token cloudflare/tokens/AccountToken again: an earlier create of it did not finish, and deploy can't look up what it made. If it made one, that one has no record, so find it at the provider and delete it by hand
```

The warning is also emitted as the event `reconciler.create.repeated`. Check the provider's console for a second resource of that type, and delete the one that state does not name.

Any retired instances left behind by an interrupted create-first replacement appear as `delete-retired` in `plan` and retry automatically on the next `deploy`. If a resource was created without saving a required output, the next `deploy` backfills it via `read` (or prompts you to recreate it with `--replace` when `read` is unsupported).

## Interrupted deletes

A provider can delete an instance before Notation saves the result. **If you still want to remove it**, rerun the destroy or deploy with the declaration still removed. Use the same app, stage and store.

**If you still declare it**, deploy checks the saved key when the provider supports reads, even with drift detection off. If the instance is gone, deploy creates it again. This can change its ID and cannot recover deleted data.

A direct reference can use the new instance's outputs. A reference to the previous state (`~state`) sees no value for the missing instance during that deploy. If the read fails, Notation blocks the affected readers. Fix the read error and retry.

## Upgrading Notation after an interrupted run

A run that a newer version of Notation starts is a new run, like any other: it reads state, not the old run's checkpoints, so the tables above apply to it.

One case is specific to an upgrade from a version before 0.33. Those versions saved the key that the provider assigned only after the resource was read back. If such a version stopped between the create and that read, the `creating` record has no key. For a class that has a `find`, the new run finds the resource. For a class without one, the new run creates it again and prints the warning from [Unfinished creates](#unfinished-creates).

## Deployment holds

Before it changes any resource, each `deploy` and `destroy` takes an exclusive hold on `<app>:<stage>`. The hold is a lease: the hold record names the holding execution and the time its lease ends.

- **While the run is going**, its process renews the lease every 15 seconds, extending it to 60 seconds from now.
- **When the run completes or fails**, it clears the hold.
- **On Ctrl-C** (`SIGINT` or `SIGTERM`), the process clears the hold and then exits, so a re-run starts at once.
- **On a crash** (`SIGKILL`, power loss, out of memory), the renewals stop and the lease expires within 60 seconds.

A second run on the same stage waits until the other run finishes, and says so:

```txt [Terminal]
Waiting for another run to finish
```

The waiting run takes the hold when the holder clears it, or when the lease that it read expires without a renewal. A live holder keeps renewing, so the waiting run waits for as long as the holder runs. Nothing needs to be cleared by hand.

### A run that loses its hold

If a laptop sleeps through a renewal, another run can take the lock after 60 seconds. Before a step or a provider write, Notation renews if the last confirmed renewal started at least 30 seconds ago. The run can continue if it still owns the lock. If another run took it, even briefly, the old run fails with `DeploymentHoldLostError`.

The shared coordinator also refuses record changes from the old run. A provider can still finish a request it already received. Check the resource and rerun the command with the current configuration.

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
