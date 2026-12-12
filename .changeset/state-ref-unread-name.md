---
"@notation/reconciler": patch
"@notation/resource": patch
---

Fixed a `~state` ref failing when its target has an output named `$unread`. Deploy took that output for a failed read.

In `@notation/resource`, an entry of `RecordedOutputs`, which `getParams` and `planParams` take as `recordedOutputs`, is now `{ outputs }` for a target with outputs, in place of the outputs themselves.
