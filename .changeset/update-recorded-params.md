---
"@notation/core": minor
---

The `update` of a resource class receives the params that the last finished deploy had, as its sixth argument, `recorded`. Use it to tell a setting that your code had from one that someone else made. `state` can have both, because it comes from the last read. A param that holds a credential or a sensitive value is `undefined` in `recorded`, with its name kept.
