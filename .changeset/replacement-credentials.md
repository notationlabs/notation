---
"@notation/reconciler": patch
---

Make credential values available to plan as well as deploy. A replacement needs the value even if the revision is unchanged. Notation checks sources for the replacement and any dependents it must recreate before deleting them. If the check fails, restore access to the named source and retry. A source that depends on a new or replaced resource must wait until its inputs exist.
