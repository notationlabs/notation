---
"@notation/state": patch
"@notation/resource": patch
"@notation/cloudflare": patch
"@notation/core": patch
"@notation/reconciler": patch
---

A failed delete keeps the resource in state. TypeScript providers can throw `ResourceDeletionRefusedError` when the provider definitely rejected a delete. If a read confirms the instance is still there, Notation clears the mark for that attempt.

After an interrupted delete, plan treats provider-assigned IDs and computed outputs as uncertain. Deploy checks readable resources marked `pendingDelete` before reusing outputs, including through `~state`, even with drift detection off.

If a replacement loses its reply and lookup returns the original key, Notation keeps both sets of dependencies so destroy can still remove resources in order. Switching engines preserves extra fields on resource records.
