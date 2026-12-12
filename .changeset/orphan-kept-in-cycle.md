---
"@notation/reconciler": patch
---

Fixed deploy deleting a resource that it had just said it would keep. When the code no longer declares a resource and its class is not available, deploy leaves the resource in place, with the resources that it depends on, and warns about it. If the resource was in a cycle, deploy could still delete the other members. It now decides what to keep before it deletes anything.
