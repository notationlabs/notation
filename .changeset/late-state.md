---
"@notation/core": patch
---

An update of a resource can now tell if its `state` was read later than the last write, such as after a destroy that failed. Use `isLateState(state)` of `@notation/resource` in a resource class. Such a state can have settings that someone else made.
