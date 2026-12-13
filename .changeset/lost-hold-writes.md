---
"@notation/reconciler": patch
---

Fixed deploy and destroy writing state after they lost the deployment hold. If the hold was lost while a provider call was running, for example because a long-running host aborted the deploy, the result of the call was still written to state. State now keeps what it had before the call, and the next deploy or destroy recovers from that. A create whose outcome is not known is also no longer looked up after the hold is lost.

The lease from `keepDeploymentHold` has a new property, `lost`, which is true once the process knows that the hold is lost.
