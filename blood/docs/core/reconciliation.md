# Reconciliation

Reconciliation in Notation Deploy keeps live cloud infrastructure aligned with your Blood declarations. [`notation plan`](../cli/plan.md) previews changes. [`notation deploy`](../cli/deploy.md) applies them in dependency order.

Without `--live`, the CLI simulates deployments in `.notation/fake/` without calling cloud APIs. Pass `--live` to reconcile against your real cloud account.

## First deploy

On an empty stage, `plan --live` compares your declarations against empty state and orders every resource from dependencies to dependents:

```sh [Terminal]
notation plan --stage dev --live
```

```txt [Output]
Planning orders:dev
AWS 123456789012, eu-west-2

+ aws:sqs-queue:orders
+ aws:lambda:checkout

Plan for orders:dev
  + 2 to create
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
AWS 123456789012, eu-west-2

~ aws:lambda:checkout
  ·············
  - Timeout: 30
  + Timeout: 40
  ·············

Plan for orders:dev
  ~ 1 to update
  · 1 unchanged
```

Unchanged resources remain `noop` and keep their persisted state and physical names intact.

## Drift detection

Deploy reads live resources by default to detect manual console edits or out-of-band deletions:

```txt [Output]
Planning orders:dev
AWS 123456789012, eu-west-2

~ aws:sqs-queue:orders
  ········································
  Drift: changed outside Notation
  ········································
  - VisibilityTimeout: 5  # in AWS
  + VisibilityTimeout: 60  # in your code
  ········································
+ aws:sqs-queue:orders-failed  deleted outside Notation

Plan for orders:dev
  + 1 to create
  ~ 1 to update
```

When a provider still reports an old value just after an update, Notation lists the affected fields and ignores that value during the provider’s read delay. Deploy restores declared values and ignores provider-applied defaults on unset optional fields. If a deleted queue is recreated, its previous messages cannot be recovered.

Deploy also reads a resource before it updates it. If you change one setting in your code, and someone changed another one outside Notation, the plan shows both. The update sets the other one back to the value in your code:

```txt [Output]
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

Skip live reads for faster runs with `--no-drift-detection`. The plan then doesn't show what an update sets back:

```sh [Terminal]
notation deploy --stage dev --live --no-drift-detection
```

Skipping drift detection still allows recovery reads. After an [interrupted delete](./recovery.md#interrupted-deletes), deploy checks a readable instance before reusing its outputs.

## Replacement

Changing an immutable or key parameter – such as switching an SQS queue to `fifo: .Some(true)` – forces replacement. The old resource and its data are deleted, so messages remaining in an old queue are lost.

```txt [Output]
Planning orders:dev
AWS 123456789012, eu-west-2

With data loss:

± aws:sqs-queue:orders
  ······························································
  - FifoQueue: false
  + FifoQueue: true  # forces replacement
  ······························································
  Creates a new queue, then deletes the old one and its messages
  ······························································

Plan for orders:dev
  ± 1 to replace
  · 1 unchanged
```

The `±` row explains which copy deploy creates or deletes first. With a generated physical name, the two copies can coexist until other resources use the new one. When the copies cannot coexist, deploy must delete the old copy first.

For a KV value, changing the key allows creation first. Forcing a replacement at the same key deletes the value first. Check [replacement credentials](./secrets.md#credentials-for-replacements) for any dependents that must be recreated.

If a delete-first replacement fails after Deploy deleted the dependents that blocked it, Deploy creates those dependents again in the same run, as long as every resource they use still exists. Other resources that depend on the failed replacement stay as they are until the next deploy.

If resources form a dependency cycle through optional, non-replacing contributions on an updatable resource such as a Worker or Lambda, Deploy creates that resource first as a placeholder, applies its peers, and then updates the placeholder with the resolved contributions. Cycles that cannot be broken this way fail planning before any cloud call runs.

## Loss protection

Protected resources, such as Cloudflare KV namespaces, R2 buckets, and Worker scripts with Durable Object namespaces, block destructive replacements during `plan` and `deploy`.

To intentionally replace a protected resource, preview the instance hash with `--replace <id>` and confirm data loss with `--override-loss-protection <id>`:

```sh [Terminal]
notation plan --stage prod --live --replace cloudflare:kv-namespace:orders-kv
notation deploy --stage prod --live --replace cloudflare:kv-namespace:orders-kv@3c1f9a02 --override-loss-protection cloudflare:kv-namespace:orders-kv
```

Some immutable constraints – such as moving a protected resource to a different Cloudflare account or removing a required catalog token – cannot be bypassed with `--override-loss-protection`.

## Cleanup and concurrency

When you remove a resource from your Blood code, the next `deploy --live` asks before deleting data that your code cannot restore. It deletes removed resources last, in reverse dependency order. Plan lists these resources as `delete-orphan`. If an orphan's provider package is no longer available, Deploy warns and leaves both the orphan and the resources it depends on in place as `keep-orphan`.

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
