# Reconciliation

[Plan](../cli/plan.md) compares your declarations with recorded state and checks for drift. [Deploy](../cli/deploy.md) applies changes in dependency order and removes resources you deleted from code.

## First deploy

On an empty stage, `notation plan` compares your declarations against empty state and orders every resource from dependencies to dependents:

```txt [Terminal]
Planning orders:prod

+ aws:sqs-queue:orders
+ aws:lambda:process-order

Plan for orders:prod
  + 2 to create
```

Running `notation deploy` acquires an exclusive lock on `<app>:<stage>`, creates the queue first, resolves its generated URL and ARN, and then creates the Lambda function.

## In-place updates

When you edit a mutable parameter – such as increasing a Lambda function's `timeout` – Notation updates the existing resource in place without downtime:

```txt [Terminal]
Planning orders:prod

~ aws:lambda:process-order
  ············
  - Timeout: 3
  + Timeout: 5
  ············

Plan for orders:prod
  ~ 1 to update
  · 1 unchanged
```

Unchanged resources remain `noop` and keep their persisted state and physical names intact.

## Drift detection

When your code matches state, Notation calls `read` on live resources by default to detect manual console edits or out-of-band deletions:

```txt [Terminal]
Planning orders:prod

~ aws:sqs-queue:orders
  ········································
  Drift: changed outside Notation
  ········································
  - VisibilityTimeout: 5  # in AWS
  + VisibilityTimeout: 60  # in your code
  ········································
+ aws:sqs-queue:orders-dlq  deleted outside Notation

Plan for orders:prod
  + 1 to create
  ~ 1 to update
```

Notation ignores provider-applied defaults on unset optional fields.

Deploy also reads a resource before it updates it. If you change one setting in your code, and someone changed another one outside Notation, the plan shows both. The update sets the other one back to the value in your code:

```txt [Terminal]
~ aws:sqs-queue:orders
  Drift: changed outside Notation
  ········································
  - DelaySeconds: 0
  + DelaySeconds: 10
  ········································
  - VisibilityTimeout: 5  # in AWS
  + VisibilityTimeout: 60  # in your code
```

- **The read fails** – Deploy stops before it changes the resource, and the plan fails too. If an earlier update stopped halfway, deploy updates the resource anyway, because that may be the only way to repair it. The plan then can't show what someone changed outside Notation.
- **Your change is meant to fix the failing read** – Deploy with `--no-drift-detection`. Check the resource yourself first, because the plan doesn't show what the update sets back.
- **Someone changed a setting that only a replace can change** – The update doesn't touch it. The next plan after the update shows it.

Skip live checks for faster runs with `--no-drift-detection`. The plan then doesn't show what an update sets back:

```sh [Terminal]
@pm.run("notation", "deploy --no-drift-detection")
```

Skipping drift detection still allows recovery reads. After an [interrupted delete](./recovery.md#interrupted-deletes), deploy checks a readable instance before reusing its outputs.

### Settings that your code leaves out

Plan doesn't show a setting that someone changed outside Notation if your code doesn't have it and the resource has no default for it. Many AWS updates remove such a setting unless the request contains it. So for most AWS resources, and for many Cloudflare resources, deploy reads the resource before an update and sends these settings back.

- **You delete a setting from your code** – Deploy removes it from the resource too, or refuses if the provider can't remove it.
- **The provider refuses a setting that deploy sends back** – The deploy fails, and the error names the settings. Set them in your code.
- **A setting contains a secret, or the provider doesn't return all of it** – Deploy doesn't send it back, so an update might remove it. The description of the resource in your editor names these settings.
- **Someone changes the setting while deploy makes the update** – Their change can be lost.

### Changes that an update can undo

An update can undo a change that someone made outside Notation. This matters most for a resource that controls access, because the update can let someone in again.

**If your code for the resource hasn't changed**, plan shows a changed setting as drift, and deploy restores the value in your code. Plan doesn't show a setting that your code leaves out, unless the resource has a default for it. For some resources, plan also doesn't show that someone removed a setting that your code has.

**If you changed the code of the resource**, plan shows only your own change. But many updates send all the settings in your code, so they can undo another change too. For example:

1. Your code allows two IP ranges, and someone removes one of them in the console.
2. You change only the description in your code.
3. Plan shows only the description, but the update allows both IP ranges again.

**If a deploy failed**, the next one can remove a setting that someone else added. For example:

1. Someone adds an IP range to block in the console.
2. You add the same setting to your code, and the provider refuses the update.
3. You remove the setting from your code again.
4. Plan shows that the setting will be deleted, and the update removes the IP range that someone else added. If the provider can't remove the setting, deploy fails instead.

To avoid this, change a resource that controls access in your code, and not in the console. If someone had to change it in the console, make the same change in your code before the next deploy. To see whether someone changed a setting that your code has, run `notation plan` before you edit your code.

Cloudflare API tokens and most Access resources are stricter. Deploy refuses an update that would remove a setting that your code never had, if the setting can limit access. The error names the setting. Add it to your code, or remove it in the dashboard. Until then, deploy can't change the resource. If plan shows the setting as drift, deploy also fails when your code hasn't changed.

Deploy still removes a few settings that clearly give more access, such as a linked policy that allows everyone. There is a gap after a destroy that failed, or a write whose result deploy couldn't read. If the Blood engine or v0.45.0 ran the deploy after that, a later deploy can remove a setting that someone else made. A replacement creates a new resource without any of these settings.

## Replacement

Changing an immutable or key parameter (such as switching an SQS queue to `fifo: true`) forces replacement. The old resource is deleted with its data, so messages that are still in the old queue are lost.

When a resource is marked **Untested**, plan and deploy refuse any change that would replace it, including `--replace` with `--override-loss-protection`. You can still update it in place or destroy it.

Notation picks create-first or delete-first based on whether the new instance can coexist with the old one:

```txt [Terminal]
Planning orders:prod

With data loss:

± aws:sqs-queue:orders
  ······························································
  - FifoQueue: false
  + FifoQueue: true  # forces replacement
  ······························································
  Creates a new queue, then deletes the old one and its messages
  ······························································

Plan for orders:prod
  ± 1 to replace
  · 1 unchanged
```

- **Create-first** – Resources with a generated [physical name](./physical-names.md) or a parameter change that forces replacement at a different key on a class with `replaceCreatesFirst` create the replacement while the old resource stays live, update downstream dependents in place, and delete the retired instance at the end of the deploy.
- **Delete-first** – Resources that must reuse a key, including a KV value replaced at the same key with `--replace`, delete blocking dependents in reverse dependency order, delete the target, create the replacement, and redeploy dependents.

If two resources form a circular dependency through optional, non-replacing `contribute()` calls on an updatable resource, Notation creates that resource as a placeholder first, applies the other members, and then updates the placeholder once with the contributions. A cycle that this cannot apply fails with `ResourceCycleError` before deploy changes anything: members whose types block each other's delete, a placeholder whose type blocks the delete of a member it takes a contribution from, and a member that reads an output of the placeholder that an update can change.

## Loss protection

Resources guarded by `rejectChange` or parameter-level `rejectReplace` block destructive updates, forced replacements, or orphan deletions during `plan` and `deploy`. Each type of resource decides which of these to block. A KV namespace blocks a forced replacement, but not its removal from code.

To intentionally replace a `rejectChange`-protected resource, preview the instance hash with `notation plan --replace <id>` and confirm data loss with `--override-loss-protection`:

```sh [Terminal]
@pm.run("notation", "plan --stage prod --replace bucket:orders-archive")
@pm.run("notation", "deploy --stage prod --replace bucket:orders-archive@3c1f9a02 --override-loss-protection bucket:orders-archive")
```

Parameter-level `rejectReplace` checks cannot be bypassed with `--override-loss-protection`.

## Cleanup

When you remove a resource from code, the next `notation deploy` deletes it. The plan shows it with a `-`. If the resource has data, such as the messages in a queue, deploy asks before it deletes them. Deploy deletes these resources last, in reverse dependency order. If an orphan's provider package is no longer available, Notation warns and leaves it in place, with the orphans that it depends on. `notation plan` shows these with a `!`.

[`notation destroy`](../cli/destroy.md) tears down every resource tracked in a stage in reverse dependency order:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

## Stateless mode

When `notation.config.ts` sets `state: false`, `notation deploy` skips the durable state graph and runs `deployStateless` instead.

::table{stack=false}

| Stateful deploy                                                    | Stateless deploy                                                         |
| :----------------------------------------------------------------- | :----------------------------------------------------------------------- |
| Acquires an exclusive deployment hold                              | Takes no lock, requiring a single writer at a time                       |
| Plans diffs against stored state and live reads                    | Each stateless driver reads live provider state directly                 |
| Supports `plan`, `destroy`, orphan cleanup, and placeholder cycles | Rejects `plan`, `destroy`, and cycles; leaves removed resources in place |
| Runs independent resources concurrently up to `--concurrency`      | Deploys resources sequentially in topological order                      |

::

Every resource in a stateless deployment must come from a `/stateless` subpath. If any resource is stateful, depends on a resource from another graph, or forms a cycle, `deploy` fails before making provider calls (see [State](./state.md#stateless-deployments)).
