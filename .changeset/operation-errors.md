---
"@notation/resource": minor
---

Add the error handling that provider runtimes share: `OperationError`, `findOperationError`, `matchesText` and `handleOperationError`. An operation lists the errors it expects, each with matchers and an action: fail, take over an existing resource (`"alreadyExists"`), return a value, retry after a delay, or fail with a message. Also add `query`, `definedStrings` and `withoutNulls`, which build a query string and remove `null` members from a response.
