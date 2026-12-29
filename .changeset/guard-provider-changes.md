---
"@notation/resource": minor
"@notation/reconciler": minor
"@notation/aws": patch
"@notation/cloudflare": patch
"@notation/1password": patch
---

Stateful deployments check the lock before provider changes, including AWS retries through the Smithy Node transport, Docker builds, logins and pushes, and guarded 1Password creates. If another deployment takes the lock, requests already sent can still succeed. Check the affected resources before retrying. Stateless deploys take no lock.

For custom providers, the reconciler checks global `fetch` requests except GET and HEAD and rejects automatic redirects on writes. With other clients, call `beforeChange` from `@notation/resource` and await it before each write attempt. For internal retries, pass the signal from `changeSignal` after the check.

Hosts can install callbacks with `setBeforeChange` or scope checks to an operation with `guardChanges` from `@notation/reconciler`. Custom `DeploymentHoldLease` implementations must provide `renew` and `changeSignal`. Stopping a lease invalidates it locally.
