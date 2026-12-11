---
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/core": minor
"@notation/cli": minor
---

Deploy now creates, updates and replaces resources as a graph. Resources that don't depend on each other change at the same time, up to a limit of 10 by default, which `--concurrency` on `notation deploy` and `notation destroy` sets. A resource that fails no longer stops the deploy: only the resources that need it are left as they are, and deploy then reports every failed and skipped resource together. Events from different resources can interleave.

A dependency cycle is applied once: the placeholder is created or replaced without the contributions of the other members, the other members are applied, and the placeholder is then updated with the contributions. Deploy and plan now refuse, before any change, the cycles that this can't apply: members whose types block each other's delete, a placeholder whose type blocks the delete of a member it takes a contribution from, and a member that reads an output of the placeholder that an update can change. Before, such a cycle could fail partway through a deploy.

A resource that moves away, in code, from a resource that the same deploy replaces delete-first is deleted and created again, where before it was updated.

The step keys of deploy have changed, so a deploy that was interrupted before an upgrade does not resume after it. Run it again.
