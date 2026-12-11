---
"@notation/reconciler": patch
---

Fixed a resource that takes a credential being left with a revoked value after a deploy was redelivered. When a deploy stopped after the provider call that created or updated the resource, and before deploy recorded it, the redelivery rotated the credential again and recorded the new version, while the resource still held the old value. Later deploys then found nothing to change. Deploy now records the version that the provider received, so the next deploy updates the resource. This also covers a create whose outcome was unknown and whose lookup found the resource.
