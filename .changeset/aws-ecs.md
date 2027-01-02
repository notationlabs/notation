---
"@notation/aws": minor
---

Add Amazon ECS as an optional service. Install `@notation/blueprints-aws-ecs` and import `ECSTaskDefinition` and `ECSService` from `@notation/aws/resources/ecs`. Deploy registers a new revision when a task definition changes, and moves the service to it.

`ECSTaskDefinition` refuses `environment`, the `options` of `logConfiguration` and the `driverOpts` of a Docker volume, because Notation would store their secrets in its state. Use `secrets` for values from Secrets Manager or SSM. `ECSService` also sets up Service Connect, an EBS volume for each task, VPC Lattice target groups and the resolution of metrics. ECS doesn't return these settings, so deploy can't notice a change made outside Notation. The log options of Service Connect can only be those of the `awslogs` driver, because others can be secrets. `ECSService` doesn't manage gateway connectors. The resources have no Blood version.

The same path also exports:

- `ECSCluster` creates a cluster with its capacity providers and defaults
- `ECSGateway` creates a public or private gateway in the subnets that you choose

`ECSDaemonTaskDefinition` and `ECSGateway` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them

None of these has a Blood version.
