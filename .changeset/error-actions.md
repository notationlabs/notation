---
"@notation/resource": minor
---

Add `actOnError`, which a provider's `send` uses to act on an error that a blueprint lists for a call. A `retry` error is tried again, an `already exists` error of a create takes over the existing resource, and every other error fails. A resource can give its own action for an error's kind or code: `"return undefined"` returns undefined in place of the call's answer, and `{ message }` fails with the message. `createMayHaveApplied` tells a provider's `send` whether a create that failed may have made the resource. It uses the blueprint's `callMayHaveApplied` of the error when the blueprint gives one.
