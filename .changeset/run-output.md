---
"@notation/cli": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/state": minor
"@notation/aws": minor
"@notation/cloudflare": minor
---

`plan`, `deploy`, `destroy` and `watch` have new output. A plan shows each changed field with its old and new value, says what happens to the old copy of a replaced resource, and lists changes that lose data last. A deploy shows one row for each change, says what it waits for, and ends with the result and the public URLs. An error appears once, with the call that failed and the place in your code.

`notation status` lists what is deployed, from the saved state.

`notation plan` works before the state store exists.

`deployApp` and `destroyApp` return the result of the run. The JSON events have a time, and `reconciler.resource.finished` and `reconciler.run.finished` say what happened to each resource and to the whole run. Plan nodes have `changes` and `group`, and a resource class can set `publicUrls`.
