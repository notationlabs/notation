---
"@notation/reconciler": minor
---

The error for a replace or update that deploy decides after it applied a resource, and can't make in the same deploy, now says what it saw. It names the param that changed and the output of another resource that the param takes, and whose change the credential rotation was for. It also says why the replace can't happen now: the records that block the delete, the consumers that already took the resource's credentials, or the credential that deploy doesn't hold. When the rotation was for another resource's change, it says to deploy again now. When it was for the resource's own change, as when the resource is renamed, each deploy rotates again and will likely fail in the same way, so it says to change the code instead. It also says that the resource, and those that the failure leaves as they are, can hold a revoked credential value until a deploy succeeds.
