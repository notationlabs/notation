---
"@notation/cli": patch
"@notation/core": patch
---

`notation deploy` and `notation destroy` now stop with an upgrade message when the remote state store cannot read workflow history. Previously, both commands could hang after printing the execution ID.

Notation 0.38.0 introduced this requirement. If you last deployed a managed store with an earlier version, update `@notation/cloudflare` to match the CLI and run `notation state deploy` before your next deploy or destroy.
