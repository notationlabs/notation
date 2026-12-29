---
"@notation/state": patch
"@notation/reconciler": patch
---

After a failed delete, Notation reads the resource. If it is gone, the deploy or destroy continues. If it is still there, the next plan isn't affected by the failed delete.

After an interrupted delete, plan treats provider-assigned IDs and computed outputs as uncertain. Deploy checks readable resources marked `pendingDelete` before reusing outputs, including through `~state`, even with drift detection off.

If a replacement loses its reply and lookup returns the original key, Notation keeps both sets of dependencies so destroy can still remove resources in order. Switching engines preserves extra fields on resource records.
