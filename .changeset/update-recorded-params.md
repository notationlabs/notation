---
"@notation/core": minor
---

The `update` of a resource class receives the params of the last create or update that finished, as its sixth argument, `recorded`. Use it to tell a setting that your code had from one that someone else made. `state` can have both, because it comes from the last read. A param that holds a credential or a sensitive value is `undefined` in `recorded`, with its name kept. After deploy took over an existing resource, `recorded` is absent until an update has finished.
