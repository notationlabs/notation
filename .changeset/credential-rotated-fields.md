---
"@notation/reconciler": patch
---

Fixed a resource that takes the same credential in two fields keeping a revoked value in one of them. When an update rotated the credential, such as a drift update for a field that the remote lost, deploy sent only the fields that had changed, but recorded the new version for every field. The other field kept the old value, which the rotation had revoked, and later deploys found nothing to change. The update now sends every field that takes the rotated credential. A field that only a replace changes is still left out of the update.
