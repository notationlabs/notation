---
"@notation/reconciler": minor
---

Keep the deployment hold with a lease. The hold record now names the holding execution and the time its lease ends (`{ executionId, expiresAt }`). A run takes the hold when it is free or the lease has expired, and otherwise waits until the holder changes or the lease runs out. `keepDeploymentHold` (`@notation/reconciler/durable`) renews the lease every 15 seconds from the host process, for 60 seconds at a time. `deploy` and `destroy` now require its result as the `lease` option, and check it before each step inside the hold. A run whose hold another execution took, or whose host released it, fails with `DeploymentHoldLostError` and never takes the hold back. Remove `clearDeploymentHold`: a hold whose holder has stopped expires. A hold written before this change reads as an expired lease. Remove the second reconcile of a resource whose replayed operation did not receive a rotated credential, and `findCredentialsNotReceived`.
