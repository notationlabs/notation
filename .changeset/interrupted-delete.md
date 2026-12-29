---
"@notation/state": patch
"@notation/reconciler": patch
---

State records can carry `pendingDelete` when a delete was interrupted. Deploy checks whether the instance still exists before reusing its outputs, including through `~state` references. This check runs even with drift detection off.
