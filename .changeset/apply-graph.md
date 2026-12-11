---
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/core": minor
"@notation/cli": minor
---

Deploy now creates, updates and replaces resources as a graph. Resources that don't depend on each other change at the same time, up to a limit of 10 by default, which `--concurrency` on `notation deploy` and `notation destroy` sets. A resource that fails no longer stops the deploy: only the resources that need it are left as they are, and deploy then reports every failed and skipped resource together. Events from different resources can interleave.

A dependency cycle is applied once: the placeholder is created or replaced without the contributions of the other members, the other members are applied, and the placeholder is then updated with the contributions. Deploy and plan now refuse, before any change, the cycles that this can't apply: members whose types block each other's delete, a placeholder whose type blocks the delete of a member it takes a contribution from, and a member that reads an output of the placeholder that an update can change. Before, such a cycle could fail partway through a deploy.

When a resource needs a credential that deploy must rotate, the resources that take the same credential still run one at a time, and those that took the old value are updated right after the rotation, now alongside the resources that follow. Resources that take credentials of two producers that share a resource also run one at a time. When one resource needs new values of several credentials, deploy rotates them all before it updates the resources that took the old values, and updates each of those once, with every new value it takes, before it rotates another credential. If a resource that takes a credential fails, deploy no longer rotates that credential for a later resource, since the rotation would revoke the value that the failed resource still uses: the later resource is left as it is and reported. A deploy that was redelivered after a resource received a credential, and before deploy recorded it, now updates that resource in the same deploy rather than the next.

A resource that moves away, in code, from a resource that the same deploy replaces delete-first is still updated before the delete, as before. In rare states this order conflicts with the order of the code, and deploy then deletes the resource and creates it again. Deploy and plan refuse, before any change, a replace that has to delete records which block each other's deletes in a loop, and name them. This can happen when a retired instance that an earlier deploy did not delete uses a record that uses its replacement. Before, such a deploy failed partway through.

The step keys of deploy have changed, so don't resume a deploy that was interrupted before the upgrade. Start a new one.
