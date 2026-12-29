---
"@notation/state": patch
"@notation/reconciler": patch
---

State records can carry `pendingDelete` when a delete was interrupted. Deploy checks whether the instance still exists before reusing its outputs, including through `~state` references. This check runs even with drift detection off.

After a failed delete, the engine reads the resource. If the resource is gone, the deploy continues. If it is still there, the record keeps no mark of the delete, so the next plan is not affected by it.
