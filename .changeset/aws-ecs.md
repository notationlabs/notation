---
"@notation/aws": minor
---

Add resources of Amazon ECS, an optional service. Install `@notation/blueprints-aws-ecs` and import them from `@notation/aws/resources/ecs`:

- `ECSCluster` creates a cluster with its capacity providers and defaults
- `ECSDaemonTaskDefinition` and `ECSGateway` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them

None of them has a Blood version.
