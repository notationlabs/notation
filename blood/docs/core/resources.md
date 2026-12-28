# Resources

Every cloud resource in Notation Deploy has a stable logical ID and a record in state. Declare resources with logical IDs, organize related resources into groups, and wire dependencies across modules.

## Logical identity

Each resource has a provider type such as `aws/sqs/Queue` and a unique logical ID. State keys every record by its ID, so renaming a Blood variable or moving a declaration between files never replaces the cloud resource.

Declare resources with stable logical IDs without embedding the stage name. A KV namespace also needs a title that differs across stages.

::code-group

```blood [infra/orders.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders-api")
    let orders = Orders.queue_with(visibility_timeout: .Some(60))
    let checkout = runtime.checkout.lambda_with(id: .Some("checkout"))
    api.post("/orders", checkout)
}
```

```blood [infra/orders.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let app = notation.Infra.app()
    let stage = notation.Infra.stage()
    let settings = notation.cloudflare.kv_namespace(
        id: "orders-kv",
        title: "$app--$stage--orders-settings",
    )
    let _ = settings.document<OrderSettings>(
        id: "orders-settings",
        key: "settings",
    )
}
```

::

Service IDs allow 1 to 64 letters, digits, hyphens, or underscores. Low-level resource IDs accept up to 64 bytes so prefixes like `bucket:receipts` stay intact. A Lambda or Worker derives its default ID from the function name; passing `id: .Some("checkout")` keeps the deployed identity stable even if you rename the handler.

**Removing a resource from code deletes it.** The next `deploy`, or the next save in `watch`, deletes the removed resource and its data without asking. Changing a resource ID deletes the old resource and creates a new empty one. Durable Objects enable [deletion protection](../providers/cloudflare/durable-objects.md) by default, and Cloudflare refuses to delete nonempty [R2 buckets or catalogs](../providers/cloudflare/r2.md). Run [plan](../cli/plan.md) first and inspect lines starting with `-`, `-/+`, or `+/-`.

Declaring the same ID twice or reusing an ID for a different resource type fails validation before deployment.

## Resource groups

High-level helpers bundle multiple cloud resources under one group while tracking every member separately in state. For example, a Lambda declaration creates the function, its executable archive, its IAM role, its inline policy, and its log group under `lambda:checkout`.

Access the returned handle to contribute extra configuration or permissions while [`notation viz`](../cli/viz.md) renders the group as a nested subgraph.

::code-group

```blood [infra/orders.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let queue = Orders.queue()
    let checkout = runtime.checkout.lambda_with(id: .Some("checkout"))

    // Adds an IAM statement to the function's inline policy member.
    checkout.add_policy([queue.grant([.SendMessage])])
}
```

```blood [infra/orders.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let app = notation.Infra.app()
    let stage = notation.Infra.stage()
    let config_kv = notation.cloudflare.kv_namespace(
        id: "orders-kv",
        title: "$app--$stage--orders-config",
    )
    let config = config_kv.document<OrderConfig>(
        id: "orders-config",
        key: "config",
    )

    // Contributes fields into the underlying KV JSON document.
    config.contribute(OrderConfigPatch {
        webhook_url: "https://example.com/hooks/orders",
    })
}
```

::

Each resource belongs to at most one parent group. Deleting a single group declaration removes all of its member resources in reverse dependency order.

## Dependencies

Deploy computes execution order automatically from references in your declarations and from service `needs` rows on handlers:

- **Service dependencies** – Declaring `needs { orders.Orders }` on a Lambda connects it to the queue's URL and grants permission to send messages, ordering the queue before the function.
- **Output and credential references** – Passing an output handle, a derived value, or a credential handle adds an edge from consumer to producer.
- **Shared contributions** – Calling `add_env`, `add_policy`, `add_bindings`, or `contribute` wires references from the contributed values into the target resource.

Wire an API endpoint and a queue URL into `checkout` using output handles:

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders-api")
    let queue = Orders.queue()
    let checkout = runtime.checkout.lambda_with(id: .Some("checkout"))

    checkout.add_env([
        ("ORDERS_ENDPOINT", .Output(api.endpoint())),
        ("ORDER_QUEUE_URL", .Output(queue.url())),
    ])
    api.post("/orders", checkout)
}
```

Dependencies deploy before dependents, and orphans or stage teardowns delete in reverse dependency order. Self-references to a resource's own generated name and [state snapshot references](./outputs-and-contributions.md#state-snapshots) add no dependency edge.

## Configuration and outputs

| Value | When available |
| :--- | :--- |
| Configuration | While evaluating your Blood infrastructure code |
| Resolved parameter | Once every referenced output or credential is known |
| Output | After creation or a successful provider read |
| Credential | In memory during a write that needs its plaintext value |

Pass a [resource output](./outputs-and-contributions.md) to share values across declarations, use a [credential](./secrets.md) for secrets, and check [physical names](./physical-names.md) when locating live resources in a cloud console.
