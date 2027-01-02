---
"@notation/core": minor
---

Keep only a salted hash of each sensitive value in the state, workflow logs, plans, events and errors, such as the value of a Lambda environment variable. The first deploy replaces the values that the state already has, without changing a cloud resource. Everyone who deploys an app has to upgrade together, CI included, because an older CLI takes each hash for a changed value.

A resource class can protect several parts of a field: `sensitive` also accepts a list of paths, each with an `except` list of keys that stay visible.
