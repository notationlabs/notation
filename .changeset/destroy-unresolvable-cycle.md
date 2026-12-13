---
"@notation/reconciler": patch
---

Fixed destroy failing when the code has a dependency cycle that deploy cannot create. Deploy still refuses such a cycle. Destroy now deletes what the last successful deploy created, without a fix to the code first.
