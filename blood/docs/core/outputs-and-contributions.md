# Resource wiring

A Worker needs the name of another Worker before it can call it. A Lambda needs a queue URL and an IAM policy before it can send a message. Both connections belong in the resource graph.

## Pass an output

An output names a value that a provider supplies. Pass the reference while declaring the app and the CLI resolves it during deployment.

```blood [infra/workers.blood]
let date = std.time.Date { year: 2026, month: 10, day: 12 }
let orders = cloudflare.worker("orders", .File("orders.mjs"),
    compatibility_date: date, url: false,
)
let home = cloudflare.worker("home", .File("home.mjs"),
    compatibility_date: date,
    bindings: [
        ("ORDERS", .Service("orders")),
        ("SERVICE_NAME", .Output(orders.script_name())),
    ],
)
```

The `ORDERS` binding lets the home Worker call the orders Worker. `SERVICE_NAME` is a string for diagnostics. Both come from the same declaration.

If a plan cannot know a value yet, it reports that the value will be available after applying the change. Deploy resolves the value again when the producer is ready.

## Transform an output

Give `map` a function to run when the output is ready. The home Worker can keep a label for the service it calls.

```blood [infra/workers.blood]
let label = orders.script_name().map { name: str => "Orders from $name" }
home.add_bindings([("ORDER_LABEL", .Derived(label))])
```

Use `notation.all` when one calculation needs several outputs. The inputs arrive in the order you gave them. In the shop, both the queue URL and its ARN are strings. To pass them to checkout, change the declaration of the order route.

```blood [infra/shop.blood]
let details = notation.all([orders.url(), orders.arn()])
let summary = details.map { fields: Vec<str> => "${fields[0]}|${fields[1]}" }
let checkout = runtime.checkout.lambda_with(env: [("QUEUE_SUMMARY", .Derived(summary))])
api.post("/orders", checkout)
```

Both engines can run the function during plan and again during deploy. It should compute the result from its inputs without performing any writes. See [References](../reference/references.md#derived-values) for supported values and restrictions.

## Contribute to a resource

Another function can add configuration to an existing declaration. The shop could give the home page its own public URL.

```blood [infra/workers.blood]
home.add_bindings([("ORIGIN", .Output(home.url()))])
```

The Worker subdomain depends on the Worker. Now the Worker also needs the URL of the subdomain. Notation can create a Worker without an optional binding and add it later. If a missing field is required to create the resource or cannot be changed afterwards, the planner rejects the cycle.

In the shop, `Orders.queue()` offers two contributions to a Lambda that needs `Orders`. One supplies the queue URL. The other grants the function's IAM role permission to send to the queue.

## Read the previous value

Sometimes a contribution needs to know which Worker hosted an object **before this deployment**. A state reference captures that value once. It creates no ordering dependency.

```blood [infra/transfer.blood]
let old_name = notation.state_output("worker:orders", "ScriptName")
```

Use a state reference only in a contribution and only for a stable output. A newly declared target has no previous output. A replacement during this deploy leaves the snapshot unchanged. See [References](../reference/references.md) for the difference between state, output and credential references.
