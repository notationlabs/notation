# Reconciliation

[Plan](../cli/plan.md) compares your declarations with recorded state and checks for drift. [Deploy](../cli/deploy.md) applies changes in dependency order and removes resources you deleted from code.

## First deploy

On an empty stage, `notation plan` compares your declarations against empty state and orders every resource from dependencies to dependents:

```txt [Terminal]
Planning orders:prod

+ create aws/sqs/Queue sqs-queue:orders
+ create aws/lambda/LambdaFunction lambda:process-order

Plan: 2 to create, 0 to update, 0 to replace, 0 to recreate, 0 to delete, 0 unchanged.
```

Running `notation deploy` acquires an exclusive lock on `<app>:<stage>`, creates the queue first, resolves its generated URL and ARN, and then creates the Lambda function.

## In-place updates

When you edit a mutable parameter – such as increasing a Lambda function's `timeout` – Notation updates the existing resource in place without downtime:

```txt [Terminal]
Planning orders:prod

~ update aws/lambda/LambdaFunction lambda:process-order

Plan: 0 to create, 1 to update, 0 to replace, 0 to recreate, 0 to delete, 1 unchanged.
```

Unchanged resources remain `noop` and keep their persisted state and physical names intact.

## Drift detection

When your code matches state, Notation calls `read` on live resources by default to detect manual console edits or out-of-band deletions:

```txt [Terminal]
Planning orders:prod

~ drift-update aws/sqs/Queue sqs-queue:orders
± drift-recreate aws/sqs/Queue sqs-queue:orders-dlq

Plan: 0 to create, 1 to update, 0 to replace, 1 to recreate, 0 to delete, 0 unchanged.
```

Notation ignores provider-applied defaults on unset optional fields.

Skip live checks for faster runs with `--no-drift-detection`:

```sh [Terminal]
@pm.run("notation", "deploy --no-drift-detection")
```

Skipping drift detection still allows recovery reads. After an [interrupted delete](./recovery.md#interrupted-deletes), deploy checks a readable instance before reusing its outputs.

## Replacement

Changing an immutable or key parameter (such as switching an SQS queue to `fifo: true`) forces replacement. The old resource is deleted with its data, so messages that are still in the old queue are lost.

Notation picks create-first or delete-first based on whether the new instance can coexist with the old one:

```txt [Terminal]
Planning orders:prod

+/- replace aws/sqs/Queue sqs-queue:orders (create, then delete)
    FifoQueue forces replacement

Plan: 1 to create, 0 to update, 1 to replace, 0 to recreate, 0 to delete, 1 unchanged.
```

- **Create-first (`+/-`)** – Resources with a generated [physical name](./physical-names.md) or a parameter change that forces replacement at a different key on a class with `replaceCreatesFirst` create the replacement while the old resource stays live, update downstream dependents in place, and delete the retired instance at the end of the deploy.
- **Delete-first (`-/+`)** – Resources that must reuse a key, including a KV value replaced at the same key with `--replace`, delete blocking dependents in reverse dependency order, delete the target, create the replacement, and redeploy dependents.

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

When you remove a resource from code, the next `notation deploy` deletes it and its data. The plan shows it as `delete-orphan` (`-`). Deploy deletes these resources last, in reverse dependency order. If an orphan's provider package is no longer available, Notation warns and leaves it in place, with the orphans that it depends on. `notation plan` shows these as `keep-orphan` (`!`).

[`notation destroy`](../cli/destroy.md) tears down every resource tracked in a stage in reverse dependency order:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

## Stateless mode

When `notation.config.ts` sets `state: false`, `notation deploy` skips the durable state graph and runs `deployStateless` instead.

::table{stack=false}

| Stateful deploy | Stateless deploy |
| :--- | :--- |
| Acquires an exclusive deployment hold | Takes no lock, requiring a single writer at a time |
| Plans diffs against stored state and live reads | Each stateless driver reads live provider state directly |
| Supports `plan`, `destroy`, orphan cleanup, and placeholder cycles | Rejects `plan`, `destroy`, and cycles; leaves removed resources in place |
| Runs independent resources concurrently up to `--concurrency` | Deploys resources sequentially in topological order |

::

Every resource in a stateless deployment must come from a `/stateless` subpath. If any resource is stateful, depends on a resource from another graph, or forms a cycle, `deploy` fails before making provider calls (see [State](./state.md#stateless-deployments)).
