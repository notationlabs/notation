---
"@notation/reconciler": patch
---

When a provider refuses to delete a resource after deploy rotates its credential, deploy tries to give the running resource the new value. If deploy cannot confirm the resource is still there or cannot update it in place, `reconciler.credential.not-renewed` warns that it may still have a revoked credential.
