---
"@notation/reconciler": patch
"@notation/resource": patch
"@notation/state": patch
---

Fixed deploy and destroy losing track of a resource after a create or update that did not finish cleanly.

- If the outcome of an update is not known, state now records the dependencies and fields that it may have changed. A later deploy or destroy does not delete a dependency that the resource may still use, and the next deploy sends those fields again, even if the code has gone back to the old values.
- If the code changes before an unfinished create is recovered, deploy now looks for the resource under the params that the create sent.
- If a create or update succeeds and the read after it fails, state now records the change. The next deploy finishes the read without repeating the change. Until then, resources that read its outputs are not deployed with old or missing values.
