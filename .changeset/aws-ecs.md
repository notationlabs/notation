---
"@notation/aws": minor
---

Add Amazon ECS as an optional service. Install `@notation/blueprints-aws-ecs` and import `ECSTaskDefinition` and `ECSService` from `@notation/aws/resources/ecs`. Deploy registers a new revision when a task definition changes, and moves the service to it.

Set environment variables and log options on the containers of `ECSTaskDefinition` and `ECSDaemonTaskDefinition`, and refer to values in Secrets Manager or SSM with `secrets` and `secretOptions`. State, plans and errors contain a hash in place of each value, and a changed value registers a new revision of an `ECSTaskDefinition`. The `driverOpts` of a Docker volume are refused, because Notation would store their secrets in its state. `ECSService` doesn't manage Service Connect, EBS volumes, VPC Lattice, gateway connectors or the resolution of metrics.

The same path also exports:

- `ECSCluster` creates a cluster with its capacity providers and defaults
- `ECSDaemonTaskDefinition` and `ECSGateway` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them

None of these has a Blood version.
