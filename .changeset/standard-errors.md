---
"@notation/resource": minor
---

Add `standardError`, `standardCreateError` and `createdError`. A provider package calls one of them at the end of the `catch` of a provider call, and it throws an error. Deploy chooses its next step from the type of that error:

- `standardError(error)` throws `ResourceOperationPendingError` for an error that the blueprint gives the kind `retry`, so deploy tries the operation again after 10 seconds. It throws every other error unchanged.
- `standardCreateError(error, { outcomeUnknown })`, for the call that creates a resource, throws `ResourceCreationUnknownError` when the create may have made the resource, so deploy looks for it. When the blueprint's entry for the error has a `callMayHaveApplied` value, that value is used. Otherwise the create may have made the resource when `outcomeUnknown` is true and the blueprint doesn't list the error, or gives it the kind `retry` or `unknown`. The provider package sets `outcomeUnknown` from the error alone, and sets it to true after a network failure or a server error, for example. `standardCreateError` throws `ResourceAlreadyExistsError` for an `already exists` error, so deploy takes the existing resource over, and otherwise throws what `standardError` throws.
- `createdError(error)` throws `ResourceCreationUnknownError` with the error's message for an error of a call that a create makes after the resource exists, such as a call that configures the resource after the call that creates it. Deploy then reads the resource and updates it to match the config.

`standardError` and `standardCreateError` read the blueprint error with `matchError(error)` from `@notation/blueprints-core`, or take it as `known`, such as `standardError(error, { known: matchError(error, client.deleteBucket) })`.
