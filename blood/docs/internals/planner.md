# Planner

`make_plan` in `blood/packages/cli/plan.blood` compares the manifest with the selected deployment. It runs for a preview and again under the deployment lock before writes. The serialized plan is a report, never a list of commands to replay.

## Order the graph

`cycles.blood` finds strongly connected components with an iterative Tarjan traversal. Dependencies precede their consumers. Within a component the planner retains input order while looking for members that can start without a contribution from another member.

A placeholder must be creatable without the deferred input and able to take it later. A peer cannot rely on an output that might change during the second pass. The planner checks delete blockers too. An impossible deletion order is a reason to reject the cycle before the first create.

## Compare an instance

For each step the front end resolves parameters from the known instances. The engine compares comparable fields, applies defaults and checks the provider's replacement rules. An unknown inside a fixed field can make a replacement conditional. A read can reveal drift when the configured values otherwise match.

A create or replacement makes new outputs pending for later nodes. An update can retain immutable outputs. This is why a code update can leave a route alone while a function replacement changes its target.

## Propagate replacements

A resource that blocks deletion of its dependency may have to be replaced first. `replacements.blood` walks those blockers and rechecks the cascade before deletion. A namespace replacement that would destroy Git history requires consent for the repository too. An override attached to the namespace alone cannot grant it.

The planner also includes orphan cleanup, retired instances and credential rotations. Use [the plan schema](../reference/plan-schema.md) to inspect these cases. During apply the [scheduler](./durable-execution.md) resolves the latest outputs before deciding each write.
