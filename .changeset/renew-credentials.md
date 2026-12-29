---
"@notation/reconciler": patch
---

When a deploy rotates a credential and then can't replace a resource that takes it, for example because the provider refuses the delete, the resource that stays gets the new value. Before, it kept the revoked value until a later deploy succeeded. If the provider doesn't accept the new value, the event `reconciler.credential.not-renewed` names the resource.
