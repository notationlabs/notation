---
"@notation/resource": minor
---

Add `actOnError`, which a provider's `send` uses to act on an error that a blueprint lists for a call. A `retry` error is tried again, an `already exists` error of a create takes over the existing resource, and every other error fails. A resource can give its own action for an error's kind or code: `"return undefined"` returns undefined in place of the call's answer, and `{ message }` fails with the message. `createMayHaveApplied` tells a provider's `send` whether a create that failed may have made the resource. It uses the blueprint's `callMayHaveApplied` of the error when the blueprint gives one. `actOnError` takes `{ create }`, which says whether the call creates the resource, and `{ message }`, which gives the message of the error that it throws for a `retry` or an `already exists` error, such as a message that names the call. An error that a blueprint lists has the type `KnownError`, with a kind of `KnownErrorKind`. A `BlueprintError` of `@notation/blueprints` is a `KnownError`, so `@notation/resource` doesn't depend on `@notation/blueprints`. `ErrorActions` takes the actions that it allows as a second type argument, such as `MessageAction` for actions that never return undefined.

Add `afterCreate`, which makes the calls that a create makes after the call that created the resource. It turns every error of those calls into `ResourceCreationUnknownError`, so that deploy reads the resource in place of creating it again.

Add `everyValue`, which returns a list that fails to compile when it leaves out a value of a union type or has another value, such as `v.picklist(everyValue<BucketJurisdiction>()(["default", "eu", "us", "fedramp"]))`.
