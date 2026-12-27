# Physical names

Generating stage-scoped physical names prevents collisions when multiple stages share one cloud account. It also lets Notation Deploy replace immutable resources create-first instead of taking live infrastructure down before recreating them.

## Stage isolation

Deploy generates physical names using `<prefix><app>--<stage>--<base>-<instance><ending>`, where the instance suffix is 8 random lowercase hex characters. Because state keys every record by its logical ID, your Blood code keeps one ID across every environment while each stage provisions isolated cloud resources.

Declare resources with stable logical IDs rather than embedding stage names manually.

::code-group

```blood [infra/orders.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let _ = Orders.queue()
    let _ = Ledger.queue_with(fifo: .Some(true))
}
```

```blood [infra/orders.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let _ = runtime.orders.worker(
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
    )
}
```

::

Deploying an app named `orders-app` to `--stage prod` produces stage-scoped physical names:

| Declaration | Generated physical name |
| :--- | :--- |
| `Orders.queue()` | `orders-app--prod--orders-1a2b3c4d` |
| `Ledger.queue_with(fifo: .Some(true))` | `orders-app--prod--ledger-1a2b3c4d.fifo` |
| `runtime.orders.worker(...)` | `orders-app--prod--orders-1a2b3c4d` |

When a generated name exceeds a cloud service's maximum length, Deploy shortens the prefix-and-base portion while keeping the random instance suffix and any required ending intact. Common limits are 54 characters for Worker scripts, 64 for Lambda functions and IAM roles, 80 for SQS queues, and 128 for API Gateway APIs.

## Create-first replacement

During [`notation plan`](../cli/plan.md), uncreated physical names and pending replacements appear as `{"$unknown": "after-apply"}` because Deploy generates random suffixes only when applying changes:

```json [notation plan --live --json]
{
  "nodes": [
    {
      "id": "lambda:checkout",
      "type": "aws/lambda/LambdaFunction",
      "decision": "create",
      "params": {
        "FunctionName": { "$unknown": "after-apply" }
      },
      "dependsOn": ["lambda:checkout:code", "lambda:checkout:role"]
    }
  ]
}
```

Once a resource exists, updates reuse its persisted physical name. When an immutable property changes – or when you pass `--replace` – Deploy records a fresh physical name, creates the replacement while the previous instance stays live, updates downstream dependents to point at the new instance, and deletes the retired instance at the end of the run.

If creating the replacement fails, the previous live resource and its state record remain intact. Resources without generated names replace delete-first instead (see [Reconciliation](./reconciliation.md#replacement)).

Deploy persists the generated physical name before calling the provider create operation. If the process stops before recording the provider's response, the next deploy looks up that exact name instead of stranding the resource.

## Explicit names

Some cloud resources – such as Cloudflare [R2 buckets](../providers/cloudflare/r2.md) and KV namespace titles – require explicit user-defined names rather than generated physical names.

Read `notation.Infra.app()` and `notation.Infra.stage()` to include the app and stage in explicit names so environments never collide in a shared account:

```blood [infra/storage.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let app = notation.Infra.app()
    let stage = notation.Infra.stage()

    let _ = notation.cloudflare.r2_bucket(
        id: "bucket:receipts",
        name: "$app--$stage--receipts",
        jurisdiction: .Default,
        storage_class: .Standard,
    )
}
```

Avoid reconstructing generated names inside application code. For SQS, declare the queue service in your handler's `needs` row so Deploy supplies the active URL. For a Worker, pass `worker.script_name()` as an output reference.

A resource can also reference its own generated physical name without creating a dependency cycle, because Deploy assigns that name before resolving inputs. See the [physical names reference](../reference/physical-names.md) for every resource type's naming rule and length limit.
