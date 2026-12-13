---
"@notation/reconciler": minor
"@notation/cli": minor
---

Added the plan decision `keep-orphan`, for a resource that the code no longer declares but that deploy leaves in place. This happens when its class is not available, or when an orphan whose class is not available depends on it. Plan showed these resources as `delete-orphan`, although deploy did not delete them.
