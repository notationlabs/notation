---
"@notation/core": minor
---

Add `createNotationRouter`, which returns one router with the `deploy` and `destroy` workflows. The router takes the resources, the state backend, the registry and the event emitter from the host, and does not depend on `NodeDurableRuntime`. `deployApp` and `destroyApp` use it. The options of a run (`dryRun`, `driftDetection`, `maxOperationAttempts` and `overrides`) are now saved with the execution, and a resume reads them from the execution record. `deployApp` and `destroyApp` save the default value of an option that is not set. A resume that passes another value for one of them fails. Remove `runDurableWorkflow`: run the router with `NodeDurableRuntime.run` instead. A deploy that started before this change has no saved options, so it resumes with the default options: no dry run, drift detection on and the default number of operation attempts.
