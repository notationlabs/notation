---
"@notation/cloudflare": patch
---

Bring `WorkerScript` and `WorkerSubdomain` up to date with their blueprints. A plan or deploy right after a change of a Worker's logs, Logpush, tail consumers or preview URLs no longer reports the old setting as drift, for up to 4 seconds.
