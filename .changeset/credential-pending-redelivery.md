---
"@notation/reconciler": patch
---

Fixed a resource that takes a credential being left with a revoked value after a deploy was redelivered while its create or update was pending. When the provider's first call applied and reported that it was still in progress, the redelivery rotated the credential again, and the next attempt, which only checks on the earlier call, recorded the new version. Deploy now records the version that the call which applied sent, so the next deploy updates the resource.
