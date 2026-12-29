---
"@notation/resource": minor
"@notation/reconciler": minor
---

Stateful deployments check the lock before provider changes. A guarded global `fetch` checks every request except GET and HEAD and rejects automatic redirects on writes. A provider may still finish a request it already received.

For other clients, call `await beforeChange()` from `@notation/resource` before each write attempt. If the client retries internally, pass it the abort signal from `changeSignal()` after the check. A host can install these callbacks with `setBeforeChange()`.

`@notation/reconciler` exports `guardChanges()` to scope the checks to an operation. Custom implementations of `DeploymentHoldLease` must supply `renew()` and `changeSignal()`. `assertHeld()` renews when less than half the lease remains. Calling `stop()` invalidates the lease locally.
