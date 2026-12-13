---
"@notation/reconciler": patch
---

Plan no longer fails with a validation error such as `Invalid links for c` when a producer of a credential is deleted and created again because it blocks the delete of a resource that is replaced, and a new resource takes the producer's credential. Plan no longer shows a rotate for such a producer, which gets new credentials when it is created again.
