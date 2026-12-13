---
"@notation/reconciler": patch
---

Fixed a redelivered deploy that failed with `EFFECT_REQUEST_MISMATCH` when the process stopped while it was creating a resource that takes a credential. The redelivery rotated the credential again, and the create could not continue with the new version, so the resource kept a revoked value until the next deploy. The create now continues with the versions that the first delivery sent. If the resource exists, deploy records it with those versions and then updates it with the new value in the same deploy.
