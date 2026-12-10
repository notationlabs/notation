---
"@notation/core": minor
---

Remove resume. `createNotationRouter` now requires a `lease` option, the deployment hold lease from `keepDeploymentHold` (`@notation/reconciler/durable`), and its workflows run only the execution that the lease belongs to. `deployApp` and `destroyApp` keep the lease themselves, and take a `signal` option: when it aborts, they release the hold and reject. `NodeDurableRuntime` exposes `storeClient` for a host that calls `keepDeploymentHold`. Remove `assertResumable`, the `assertResumable` option of `NodeDurableRuntime.run`, `readExecutionDeployment`, and the `execution` option of `resolveDeployment` and `resolveDeploymentIdentity`. The run options are still saved with the execution, but are no longer compared with a later run.
