# notation destroy

Remove the resources recorded for one stage. Choose the same app, stage and state store you used to deploy it.

**A live destroy can delete stored data, including protected resources.** Replacement protection applies to deploy. Before tearing down a stage, check the account, review the recorded resources and save any data you need.

## Remove a local preview

Use the native CLI in the Blood shop.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation destroy --stage dev
```

This uses the local preview records. The simulator's KV and Durable Object values live separately in `.notation/sim.json`.

## Remove a live stage

To tear down a disposable stage, use the stage name explicitly.

```sh [Terminal]
notation destroy --stage preview --live --concurrency 1
```

The engine takes the stage lock and uses the recorded dependencies to remove consumers before their dependencies. It also tries retired instances. A provider may refuse to delete a resource that another project still uses. Fix the external reference and rerun destroy against the same store.

## What remains

- A shared state Worker can hold many deployments. Removing one stage leaves the store running.
- Cloudflare refuses to delete an [R2 catalog](../providers/cloudflare/r2.md#basin-catalog) with tables or namespaces, or a bucket with objects. Destroy can already have removed the bucket's lock rules by this point.
- A secret read from an external source remains with its owner. A token created as an app resource can be deleted.
- A missing provider class can leave a resource and its dependencies in state. Reinstall the package that exports the class and retry.
- A stateless app has no record of everything it provisioned, so it has no destroy command.

See [Recovery](../core/recovery.md) for the case where destroy can remove the current instance but an older one is still in use.
