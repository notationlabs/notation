---
"@notation/core": minor
"@notation/reconciler": minor
---

Notation runs on `@notation/durable` 0.12, which stops an execution that does not repeat its recorded steps when it resumes. Deploy now repeats the steps that obtain credentials, also when a new process resumes it.

- `NodeDurableRuntime.execution()` can return a `PrunedExecutionRecord`. Check for it before you read fields such as `params` or `outcome`.
- `NodeDurableRuntime.run()` rejects when durable stops the execution, instead of waiting forever.
- Let deploys that are running finish before you upgrade. An execution that an earlier version started can stop with an error when this version resumes it. A new deploy then finishes the work.
