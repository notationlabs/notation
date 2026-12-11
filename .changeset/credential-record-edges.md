---
"@notation/reconciler": patch
---

Fixed a failed update leaving a producer's record without the edges that the resource still has. Before a producer's operation, deploy records each credential that it rotates for a consumer, and that write also gave the record the dependencies in code. When the operation then failed, the resource still used what it had dropped in code, but state said it did not, so a later destroy or replace could delete a dependency first and the provider refused. The credential write now keeps the record's dependencies, and the operation writes the new ones when it succeeds.
