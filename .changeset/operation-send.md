---
"@notation/resource": minor
---

Add `defineSend` and `defineHttpSend`, which build a provider's `send` and `sendCreate`. A provider gives a function that makes the call, a function that reads its errors as a `Failure`, and its create wrapper. Also add the types that provider runtimes now share: `ErrorMatcher`, which matches an error by `code`, `status` and `message`, and `HttpOperation`, the shape of an HTTP API call.
