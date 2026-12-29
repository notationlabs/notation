---
"@notation/core": minor
---

When embedding Notation, remove calls to `NodeDurableRuntime.checkRemoteStore()`. The runtime checks compatibility on connection and reconnection. `NodeDurableRuntime.deployStore()` now also returns `getToken()` for the accepted token. Use `loadStateToken()` to read a configured token or `stateToken()` to validate one. All three return sensitive values. Keep them out of logs.
