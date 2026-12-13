---
"@notation/reconciler": minor
---

Deploy's cleanup of orphans and retired instances, and destroy, now run their deletes as a graph. Deletes that don't depend on each other run at the same time. A delete that fails no longer stops the run: only the deletes of the resources it depends on are skipped, and the command then reports every failed and skipped resource together. Events from different resources can interleave. Deploy's cleanup now goes on to a record's later retired instances after the provider refuses to delete one, and, among records that use each other in a loop, a refused delete no longer skips the deletes that the provider would refuse anyway while it is in use. So a deploy no longer gets stuck on two generations of retired instances that block each other by record but not by instance. Destroy, too, deletes a record's later retired instances after a refused one. When the provider refuses several retired instances of a record, the error names each refusal.
