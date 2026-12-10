---
"@notation/core": minor
---

Remove resume. `createNotationRouter` now requires a `lease` option, the deployment hold lease from `keepDeploymentHold` (`@notation/reconciler/durable`), and its workflows run only the execution that the lease belongs to. `deployApp` and `destroyApp` keep the lease themselves, and take a `signal` option: when it aborts, they release the hold and reject. `NodeDurableRuntime` exposes `storeClient` for a host that calls `keepDeploymentHold`. `NodeDurableRuntime.run` now throws `ExecutionAdmissionError` with code `EXECUTION_ID_CONFLICT` for an execution ID that already exists, instead of running that execution again: each run needs a new execution ID. Remove `assertResumable`, the `assertResumable` option of `NodeDurableRuntime.run`, `readExecutionDeployment`, and the `execution` option of `resolveDeployment` and `resolveDeploymentIdentity`. The run options are still saved with the execution, but are no longer compared with a later run.
