---
"@notation/core": minor
"@notation/reconciler": minor
---

If you embed the Blood CLI, remove calls to `serveState` and `serveSources`. Blood opens shared state and handles built-in sources directly for Blood apps. Pass the resource list to `sourceSession` and include source `ids` in prefetch requests. The provider graph identifies changes to built-in classes in `customClass`.

With `serveRequests`, match concurrent replies by `call` number. Unnumbered requests still run in order and their handlers can use the new `ask` callback. Each `serveGraph` request has its own resource outputs. Retry a params request that reads an output in `evaluation.unfinished` after that resource finishes.

To let stateless drivers use credentials managed by Blood, return the source IDs as `nativeSources` from the `serveStateless` loader. Direct callers of `statelessRun` can pass `ids` and `ask` in the optional second argument.
