---
"@notation/core": minor
---

The Blood CLI now opens shared state and resolves built-in credential sources itself. Remove uses of `serveState` and `serveSources`. Pass the resource list to `sourceSession(resources, write)` and send `ids` in prefetch requests.

`serveRequests` supplies an `ask` callback to the request handler. A `serveStateless` loader can return `nativeSources` to identify credentials managed by Blood. TypeScript providers can ask Blood to confirm the lock before a change. The provider session also redacts credentials supplied by Blood from later errors.
