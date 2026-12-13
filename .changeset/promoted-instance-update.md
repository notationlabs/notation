---
"@notation/reconciler": patch
---

Fixed deploy reporting success while a resource still had values from an interrupted update. This happened when the resource was replaced after the interrupted update, the provider refused to delete the old instance, and destroy then deleted the new instance and kept the old one in state.

The next deploy now sends every param of such an instance again. State does not show whether an update was interrupted, so this update also runs when nothing was lost. It can rotate a credential that the resource takes.
