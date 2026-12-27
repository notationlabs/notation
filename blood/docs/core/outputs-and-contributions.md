# Resource wiring

Cloud endpoints, queue URLs, and ARNs only exist after deployment, while separate modules often need to contribute permissions, bindings, or environment variables to one shared resource. Notation Deploy wires deploy-time values across resources using typed output references, derived expressions, and collected contributions.

## Passing outputs

High-level handles expose typed outputs such as `queue.url()`, `queue.arn()`, `api.endpoint()`, `worker.script_name()`, and `worker.url()`. Passing an output reference into another resource's options or a contribution orders the producer first and substitutes the real value during [`notation deploy`](../cli/deploy.md).

Wire a dead-letter queue and pass queue outputs into `checkout`, or share a Worker's deployed script name with a second Worker.

::code-group

```blood [infra/orders.blood (AWS)]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let failed = notation.aws.queue<Order>(id: "orders-failed")
    let queue = Orders.queue()
    queue.dead_letters(failed, after: 3)

    let checkout = runtime.checkout.lambda_with(
        id: .Some("checkout"),
        env: [("ORDER_QUEUE_URL", .Output(queue.url()))],
        policy: [queue.grant([.SendMessage])],
    )
    let api = notation.aws.api(id: "orders-api")
    api.post("/orders", checkout)
}
```

```blood [infra/workers.blood (Cloudflare)]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let date = std.time.Date { year: 2026, month: 10, day: 12 }
    let orders = notation.cloudflare.worker("orders", .File("orders.mjs"),
        compatibility_date: date,
        url: false,
    )
    let _ = notation.cloudflare.worker("receipts", .File("receipts.mjs"),
        compatibility_date: date,
        bindings: [
            ("ORDERS", .Service("orders")),
            ("ORDERS_SCRIPT", .Output(orders.script_name())),
        ],
    )
}
```

::

Before an upstream resource exists, [`notation plan`](../cli/plan.md) displays unresolved references as `{"$unknown": "after-apply"}`. Low-level resources can read arbitrary fields with `notation.output(resource_id, field)`, or `notation.optional_output(resource_id, field)` to omit the field when the producer does not return that output.

Always pass an output reference whole – never interpolate it directly into a Blood string. For secrets, use a credential reference rather than `notation.output` so plaintext values stay out of state (see [Secrets](./secrets.md)).

## Transforming outputs

Use `.map` on an output, joined text, or derived value to compute a new value once the input resolves. Use `notation.all` when a calculation combines several outputs, and `notation.Joined` to concatenate literal text with outputs.

Format a label from a Worker script name and a summary string from an SQS queue's URL and ARN:

```blood [infra/orders.blood]
namespace orders

pub fn wire_summaries(
    queue: notation.aws.QueueNode<Order>,
    checkout: notation.aws.Function<Order>,
) needs { notation.aws.Infra } {
    let details = notation.all([queue.url(), queue.arn()])
    let summary = details.map { fields: Vec<str> => "${fields[0]}|${fields[1]}" }
    checkout.add_env([("QUEUE_SUMMARY", .Derived(summary))])
}

pub fn wire_worker_label(
    orders: notation.cloudflare.Endpoint<()>,
    receipts: notation.cloudflare.Endpoint<()>,
) needs { notation.cloudflare.Infra } {
    let label = orders.script_name().map { name: str => "Orders from $name" }
    receipts.add_bindings([("ORDERS_LABEL", .Derived(label))])
}
```

Deploy evaluates `map` callbacks during planning when upstream outputs are already in state, and shows `{"$unknown": "after-apply"}` otherwise. During deploy, it runs the callback again once every producer finishes.

Keep `map` callbacks pure – return plain data without performing writes and without returning nested output, credential, or state references. Credentials and state snapshot references cannot appear inside `notation.all`, `.map`, or `notation.Joined`.

## State snapshots

Sometimes a resource needs a value from another resource that already depends on it, where a normal output reference would create a dependency cycle.

Call `notation.state_output(resource_id, field)` inside a contribution to read that field from the pre-deploy state snapshot without adding a dependency edge:

```blood [infra/transfer.blood]
namespace orders

pub fn record_previous_worker(audit: notation.cloudflare.Document) needs { notation.cloudflare.Infra } {
    let old_name = notation.state_output("worker:orders", "ScriptName")
    audit.contribute(AuditPatch { previous_worker: .Some(old_name) })
}
```

A state snapshot reference has no value before the target exists in state, stays unchanged if the target is replaced during the same deploy, and is only valid inside a contribution.

## Shared contributions

Separate modules can attach IAM statements, environment variables, Worker bindings, or KV document fields to one shared resource. Service `needs` rows use the same mechanism: declaring `needs { orders.Orders }` on a Lambda contributes both the queue URL variable and the send permission to `lambda:checkout`.

Attach environment variables and permissions to `checkout` from separate helpers:

```blood [infra/orders.blood]
namespace orders

pub fn attach_orders_queue(
    checkout: notation.aws.Function<Order>,
    queue: notation.aws.QueueNode<Order>,
) needs { notation.aws.Infra } {
    checkout.add_policy([queue.grant([.SendMessage])])
}

pub fn attach_orders_endpoint(
    checkout: notation.aws.Function<Order>,
    api: notation.aws.Api,
) needs { notation.aws.Infra } {
    let endpoint = notation.Joined {
        parts: [notation.value(api.endpoint()), notation.value("/orders")],
    }
    checkout.add_env([("ORDERS_ENDPOINT", .Joined(endpoint))])
}
```

Deploy sorts and merges contributions deterministically regardless of module evaluation order. If two contributions assign different values to the same key – such as `Environment.Variables.WEBHOOK_MODE` – validation stops before deployment and names the conflicting field.

Optional, non-replacing contributions on updatable resources such as Workers and Lambdas can break circular dependencies automatically during [Reconciliation](./reconciliation.md#replacement). For example, a Worker can bind its own public subdomain URL:

```blood [infra/workers.blood]
receipts.add_bindings([("ORIGIN", .Output(receipts.url()))])
```

Deploy creates `receipts` without the `ORIGIN` binding first, creates the subdomain, and then updates `receipts` with the resolved URL. If a required or immutable field closes a cycle, planning rejects the cycle before changing any resource.
