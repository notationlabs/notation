---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed plan leaving out what deploy does after it creates a resource again that was deleted outside notation. Plan showed a resource that uses it as unchanged, but the new resource has new outputs, such as an ID, and deploy then updated or replaced the one that uses it. Plan now shows these as possible changes.
