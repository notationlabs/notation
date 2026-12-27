# Reconciliation

Deploy compares three things. Your declarations describe what you want. State records what the previous deploy managed. A provider read tells the engine what exists now.

## Change a timeout

The shop gives shipping 30 seconds to process a message. Change that value to 40 while keeping the ID `ship`.

```blood [infra/shop.blood]
consume(orders, runtime.ship.lambda_with(timeout: .Some(40), memory: .Some(256)))
```

The function already exists. Its timeout can change in place, so the plan calls for an update. A change to an immutable parameter requires a different decision. For example, switching a standard SQS queue to FIFO replaces the queue.

| Situation | Usual action |
| --- | --- |
| New declaration | Create the resource and record its provider key |
| Changed, writable parameter | Update the existing instance |
| Changed immutable parameter | Plan a replacement or refuse a protected change |
| Deleted declaration | Delete the tracked instance once its dependents permit it |
| No difference | Keep the existing instance |

## Check for drift

A colleague changes a timeout in the console. The code and the last record still agree. A live plan reads the resource and can report `drift-update`. Deploy restores the declared value. If a provider reports that a queue is missing, recreation can restore the queue, but it cannot recover the deleted messages.

Provider read support varies. A plan can also leave a decision open until a dependency has reported its new outputs.

## Apply a graph

A queue has to exist before a producer can use its URL. Independent resources can make progress at the same time. Set `--concurrency 1` to run changes one at a time while debugging.

After a replacement, deploy updates dependents to use the new instance. During cleanup, it tries the retired instances recorded in state. If a provider refuses a deletion, the engine keeps enough information for the [next attempt](./recovery.md).

Use [plan](../cli/plan.md) to inspect the graph and [deploy](../cli/deploy.md) to apply it. A new deploy evaluates the current graph again.
