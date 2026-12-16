---
"@notation/cli": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/std": minor
"@notation/cloudflare": minor
---

Set `state: false` in `notation.config.ts` to run `notation deploy` without a state store. Import resources from `@notation/std/stateless` and `@notation/cloudflare/stateless` to deploy files, Workers and KV directly against live provider state. Embedded callers can use `deployStatelessApp`.

Run only one deployment at a time against the same resources. Stateless deployments take no lock and leave resources in place when you remove them from code.
