---
"@notation/resource": minor
"@notation/reconciler": minor
---

A `"param"` schema item can declare `default`: the value that the remote holds when the param is unset. Plan and drift detection fill it into the desired params and the state params wherever they leave the param unset, and never into a read. With `default: null`, a param left unset in config is compared with a read that returns `null`, so drift notices a field that was set outside Notation, and plans an update whose `patch` holds `null`. The params that operations receive are not filled.

Diffing compares a `null` param, and still skips an `undefined` one. `null` means that the field is known to be unset, and `undefined`, or a missing key, means that the param is not managed, or that the read did not return it. A read should return `null` for a field that the remote has unset.
