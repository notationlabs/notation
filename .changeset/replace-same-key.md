---
"@notation/reconciler": patch
"@notation/resource": patch
"@notation/core": patch
"@notation/cloudflare": patch
---

`--replace` now works on a `KVValue` or `KVJsonValue`. It failed because deploy created the new key before it deleted the old one, although they are the same key. Deploy now deletes the key first when no param changed. This applies to every class with `replaceCreatesFirst`.
