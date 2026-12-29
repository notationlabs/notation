---
"@notation/reconciler": patch
"@notation/resource": patch
"@notation/core": patch
"@notation/cloudflare": patch
---

`--replace` now deletes a `KVValue` or `KVJsonValue` before recreating it at the same key. Previously the create failed because the key still existed. For classes with `replaceCreatesFirst` and no generated physical name, deploy deletes first when only `--replace` requires replacement, even if a mutable field changed.
