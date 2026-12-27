# Durable execution

The TypeScript engine runs a durable workflow. The native Blood engine schedules work directly and saves the resource records needed to resume an interrupted deployment. When switching engines, the common point of recovery is the [deployment state](./state-store.md).

## Inside the hold

`deploy` and `destroy` in `blood/packages/cli/engine.blood` call `with_lock`. The renewal task lives inside a scope. It stops before unlock. A long rollout or a slow provider must not give a second deployment permission to write the same records.

`deploy_locked` loads current records and replans, checks explicit overrides, prepares the recorded-output snapshot and prefetches sources. It then orders units and builds the jobs that can run concurrently. The final cleanup uses a fresh read of state. A retired instance may still be in use until every consumer has switched.

## Schedule work

`jobs.blood` converts the resource graph into a set of waits. One wait can require success. Another can simply require that a previous operation finish. For example, Cloudflare stores the lifecycle rules of a bucket as one list. Two independent writes to that list could overwrite each other, so the scheduler sequences them.

`run_jobs` in `scheduler.blood` bounds concurrency and publishes completed work under a short lock. It can release dependents while another job waits for a provider. A cycle remains one unit through its two passes so other units never see the incomplete placeholder as the final result.

## Handle failure

A provider refusal blocks work that needs the failed result. Losing access to the state store is more severe. The engine must stop issuing changes it cannot record. A deploy may have applied other changes before either failure. [Recovery](./recovery.md) uses the latest recorded operation for each resource to decide what remains.
