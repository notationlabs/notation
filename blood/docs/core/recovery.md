# Recovery

If deploy stops, keep the state store and rerun the command for the same stage. The state record tells the engine what was in progress. You can retry with either engine.

## A create stopped after the provider call

Suppose the CLI sent a request to create the shop queue and lost the connection. A timeout alone cannot tell you whether the queue exists.

1. Before creating the queue, the engine records its intended key fields, including the generated name.
2. The next deploy checks that name or uses the provider's lookup operation to find the key.
3. If the resource exists, the engine reads its settings and reconciles the differences. If the provider confirms it is absent, creation can proceed.

Cloudflare [Queues](../providers/cloudflare/queues.md) and [KV](../providers/cloudflare/kv.md) check that the name is free before creating the resource. If the response goes missing, the same deploy can look up the new ID. A later deploy refuses to take ownership by name alone.

If the provider assigns the ID and offers no reliable lookup, the next deploy warns and creates a new instance. This can happen with an [Access policy](../providers/cloudflare/access.md#change-or-delete-a-policy), an account token or a Lambda integration. Check the provider for an unused duplicate before deleting anything.

## An update stopped

A pending update records the fields being sent and the dependencies the new settings could use. Until the outcome is known, the resource might refer to the old targets or to the new ones. Notation keeps both sets in mind when scheduling deletions.

The next deploy can finish a missing read or reapply a field whose value is uncertain. A new consumer may need a [credential rotation](./secrets.md) if the original write included a one-time value.

## Both instances still exist

A create-first replacement can leave an old instance in use. The plan lists it as `delete-retired`. Look at the provider's refusal and check the resources that still refer to the old instance, including resources outside the app.

Deploy tries the other retired instances too. It records each successful deletion. Destroy can delete the current instance even while a retired one remains. In that case the oldest survivor becomes current. A subsequent deploy reapplies the writable settings because the survivor may have changed.

## Another deploy holds the lock

Check the other process before retrying. An active deployment renews its lease. When a process dies, a new writer can acquire the lease after expiry. Deleting the database to clear the lock would also remove the records you need for recovery.

See [State](./state.md) to check the database location and [plan](../cli/plan.md) to review what remains.
