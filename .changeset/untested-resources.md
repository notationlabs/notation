---
"@notation/resource": minor
"@notation/reconciler": patch
"@notation/core": patch
---

Resource authors can set `untested: true` until they can run a live test. Plan and deploy refuse to replace an untested resource, even with `--override-loss-protection`. You can still update it in place or destroy it.

Resource authors can use `requireCreateResult: true` with user-chosen keys. After an interrupted create, deploy and destroy refuse to take ownership based on the name alone.
