---
"@notation/resource": minor
"@notation/reconciler": minor
"@notation/cloudflare": minor
"@notation/aws": minor
---

Plans, events and error messages don't contain the values of sensitive params any more. JSON has `{ "$hidden": true }` in their place. A field can also hide only a part of its value with `sensitive: { path: ["Variables", "*"] }`.

`PlanNode.params` is absent if Notation can't load the class of a resource, because it can't tell which values are secret.
