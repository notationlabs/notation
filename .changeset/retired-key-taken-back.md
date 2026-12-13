---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed deploy deleting a resource that it had just created, for a type that replaces create-first with a key from code. If the key changed from `old` to `new`, the delete of `old` failed, and the code went back to `old`, deploy created `old` and then deleted it in its cleanup. State still listed it. With a `KVValue`, this happened if the key was deleted by hand, as the error of the failed create suggests.
