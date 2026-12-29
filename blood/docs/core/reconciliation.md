# Reconciliation

A live [plan](../cli/plan.md) compares your declarations with recorded state and checks for drift. A live [deploy](../cli/deploy.md) applies changes in dependency order and removes resources you deleted from code.

Without `--live`, the CLI simulates deployments in `.notation/fake/` without calling cloud APIs. Pass `--live` to reconcile against your real cloud account.

## First deploy

On an empty stage, `plan --live` compares your declarations against empty state and orders every resource from dependencies to dependents:

```sh [Terminal]
notation plan --stage dev --live
```

```txt [Output]
Planning orders:dev

+ create aws/sqs/Queue sqs-queue:orders
+ create aws/lambda/LambdaFunction lambda:checkout

Plan: 2 to create, 0 to update, 0 to replace, 0 to recreate, 0 to delete, 0 unchanged.
```

Running `notation deploy --stage dev --live` acquires an exclusive hold on `orders:dev`, creates the queue first, resolves its URL and ARN, and then creates the Lambda function.

## In-place updates

When you edit a mutable parameter – such as increasing `checkout`'s timeout from 30 to 40 seconds – Deploy updates the existing resource in place without downtime:

```blood [infra/orders.blood]
let checkout = runtime.checkout.lambda_with(
    id: .Some("checkout"),
    timeout: .Some(40), // [!code highlight]
    memory: .Some(256),
)
```

```txt [Output]
Planning orders:dev

~ update aws/lambda/LambdaFunction lambda:checkout

Plan: 0 to create, 1 to update, 0 to replace, 0 to recreate, 0 to delete, 1 unchanged.
```

Unchanged resources remain `noop` and keep their persisted state and physical names intact.

## Drift detection

When your declarations match state, Deploy reads live resources by default to detect manual console edits or out-of-band deletions:

```txt [Output]
Planning orders:dev

~ drift-update aws/sqs/Queue sqs-queue:orders
± drift-recreate aws/sqs/Queue sqs-queue:orders-failed

Plan: 0 to create, 1 to update, 0 to replace, 1 to recreate, 0 to delete, 0 unchanged.
```

Deploy restores declared values and ignores provider-applied defaults on unset optional fields. If a deleted queue is recreated, its previous messages cannot be recovered.

Deploy normally skips drift checks for a resource with a definite update. It still checks placeholders in dependency cycles. If someone also edited another of its settings in the console, a later deploy finds and repairs that edit.

Skip live reads on unchanged resources for faster runs with `--no-drift-detection`:

```sh [Terminal]
notation deploy --stage dev --live --no-drift-detection
```

Skipping drift detection still allows recovery reads. After an [interrupted delete](./recovery.md#interrupted-deletes), deploy checks a readable instance before reusing its outputs.

## Replacement

Changing an immutable or key parameter – such as switching an SQS queue to `fifo: .Some(true)` – forces replacement. The old resource and its data are deleted, so messages remaining in an old queue are lost.

```txt [Output]
Planning orders:dev

+/- replace aws/sqs/Queue sqs-queue:orders (create, then delete)
    FifoQueue forces replacement

Plan: 1 to create, 0 to update, 1 to replace, 0 to recreate, 0 to delete, 1 unchanged.
```

Deploy chooses create-first or delete-first based on whether the replacement can coexist with the previous instance:

| Symbol | Action                                                                       |
| :----- | :--------------------------------------------------------------------------- |
| `+`    | Create a new resource                                                        |
| `~`    | Update an existing resource in place                                         |
| `+/-`  | Create at a new key or generated name, then delete the old instance |
| `-/+`  | Delete blocking dependents and the old resource, then create the replacement |
| `±`    | Recreate a resource that was deleted outside Deploy                          |
| `-`    | Delete an orphan or a retired instance                                       |
| `!`    | Leave an orphan in place because its provider is unavailable                 |

For a KV value, changing the key allows creation first. Forcing a replacement at the same key deletes the value first. Check [replacement credentials](./secrets.md#credentials-for-replacements) for any dependents that must be recreated.

If a delete-first replacement fails after Deploy deleted the dependents that blocked it, Deploy creates those dependents again in the same run, as long as every resource they use still exists. Other resources that depend on the failed replacement stay as they are until the next deploy.

If resources form a dependency cycle through optional, non-replacing contributions on an updatable resource such as a Worker or Lambda, Deploy creates that resource first as a placeholder, applies its peers, and then updates the placeholder with the resolved contributions. Cycles that cannot be broken this way fail planning before any cloud call runs.

## Loss protection

Protected resources – including Cloudflare KV namespaces, R2 buckets, Queues, Vectorize indexes, Workflows, Artifacts repositories, and Worker scripts with Durable Object namespaces – block destructive replacements during `plan` and `deploy`.

To intentionally replace a protected resource, preview the instance hash with `--replace <id>` and confirm data loss with `--override-loss-protection <id>`:

```sh [Terminal]
notation plan --stage prod --live --replace kv:orders-kv
notation deploy --stage prod --live --replace kv:orders-kv@3c1f9a02 --override-loss-protection kv:orders-kv
```

Some immutable constraints – such as moving a protected resource to a different Cloudflare account or removing a required catalog token – cannot be bypassed with `--override-loss-protection`.

## Cleanup and concurrency

When you remove a resource from your Blood code, the next `deploy --live` deletes it and its data last, in reverse dependency order. Plan lists these resources as `delete-orphan`. If an orphan's provider package is no longer available, Deploy warns and leaves both the orphan and the resources it depends on in place as `keep-orphan`.

Independent resources deploy concurrently up to `--concurrency <count>`. Pass `--concurrency 1` while debugging to apply changes one at a time. The default concurrency is 10.

To tear down every resource tracked in a stage in reverse dependency order, run [`notation destroy`](../cli/destroy.md):

```sh [Terminal]
notation destroy --stage dev --live
```

## Stateless mode

When `notation.App` sets `stateless: true`, Deploy skips the deployment state store and inspects each destination directly.

| Stateful deploy                                                | Stateless deploy                                                        |
| :------------------------------------------------------------- | :---------------------------------------------------------------------- |
| Acquires an exclusive deployment hold                          | Takes no lock and expects a single writer at a time                     |
| Diffs against stored state and live reads                      | Each provider reads live destination state directly                     |
| Supports plan, destroy, orphan cleanup, and placeholder cycles | Rejects plan, destroy, and cycles and leaves removed resources in place |
| Runs independent resources concurrently up to `--concurrency`  | Rejects `--concurrency`, `--replace`, and `--credential`                |

See [Stateless deployments](./state.md#stateless-deployments) for the resources you can use without a store.
