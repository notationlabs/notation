---
"@notation/aws": minor
---

Add Amazon ECS as an optional service. Install `@notation/blueprints-aws-ecs` and import `ECSTaskDefinition` and `ECSService` from `@notation/aws/resources/ecs`. Deploy registers a new revision when a task definition changes, and moves the service to it.

`ECSTaskDefinition` refuses `environment`, the `options` of `logConfiguration` and the `driverOpts` of a Docker volume, because Notation would store their secrets in its state. Use `secrets` for values from Secrets Manager or SSM. `ECSService` doesn't manage Service Connect, EBS volumes, VPC Lattice, gateway connectors or the resolution of metrics. The resources have no Blood version.

The same path also exports:

- `ECSCluster` creates a cluster with its capacity providers and defaults
- `ECSDaemonTaskDefinition` and `ECSGateway` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them

None of these has a Blood version.
