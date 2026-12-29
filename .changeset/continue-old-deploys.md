---
"@notation/reconciler": patch
---

A worker on this version can continue a deploy or destroy that version 0.40 started. That execution goes on with the old resource IDs, and the next deploy renames them. It leaves out the checks that this version added only where the old version may already have passed them.

It stops before it changes anything, and says which command to run, in these cases:

- AWS resources of the stage are in another account or region, or none of them has a known place.
- The execution would delete data. Version 0.40 never asked for approval.
- Another run has already renamed the IDs in state.

This only affects hosts with their own dispatcher. `notation deploy`, `deployApp` and `destroyApp` always start a new execution.
