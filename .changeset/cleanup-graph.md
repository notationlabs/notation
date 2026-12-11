---
"@notation/reconciler": minor
---

Deploy's cleanup of orphans and retired instances, and destroy, now run their deletes as a graph. Deletes that don't depend on each other run at the same time. A delete that fails no longer stops the run: only the deletes of the resources it depends on are skipped, and the command then reports every failed and skipped resource together. Events from different resources can interleave.
