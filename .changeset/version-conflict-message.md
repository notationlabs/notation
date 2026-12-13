---
"@notation/state": patch
"@notation/reconciler": patch
---

A `VersionConflict` from deploy now says what happened and what to do: the record changed after the deploy read it, which happens when an earlier delivery of the same deploy ran another version of notation, or when something outside the deployment hold wrote the record; run the command again, and a new deploy starts from the record as it is now. Before, it gave only the two versions, which read like a concurrent deploy.
