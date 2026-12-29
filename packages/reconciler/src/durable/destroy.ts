import { keptElsewhere } from "../aws-target";
import { orderDestroyUnits } from "../cycles";
import { createBlocksDelete } from "../delete-cascade";
import { keep, orderDeletes, sweepSteps, sweptRecords } from "../orphan-sweep";
import { buildDeleteGraph, unblockLoops } from "../delete-graph";
import {
  getDependencyIds,
  possibleEdges,
  recordedEdges,
  retiredEdges,
} from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import { holdAwsTarget } from "./aws-target";
import { withDeploymentHold } from "./deployment-hold";
import {
  deleteResource,
  deleteRetiredOf,
  instantiateRecord,
  warnUnregistered,
} from "./reconcile";
import { runDeleteGraph } from "./cleanup";
import { throwIfFailed } from "./graph";
import { scopeStep } from "./step";
import type { DurableWorkflowOptions } from "./types";
import type { DurableStep } from "./sdk";

/**
 * Durably destroys persisted resources, each after the resources that depend
 * on it:
 *
 * 1. Collect the edges of each record: the edges in code, the edges in its
 *    record, and the edges of its retired instances.
 * 2. Keep each record whose type has no class, with a warning, and every
 *    record that it depends on. A source's record needs no class.
 * 3. Make the base order: the orphans in the order of deploy's sweep, then
 *    the resources in code in the reverse of their deploy order. A cycle
 *    that deploy refuses does not stop destroy. See `orderDestroyUnits`.
 * 4. Order the deletes with `orderDeletes`, each before the records it
 *    depends on, with the base order to break ties.
 * 5. Run the deletes as a graph, each after the deletes of the records that
 *    depend on it, and the members of a cycle one at a time in the delete
 *    order. Each delete deletes the retired instances of its record, then
 *    the record.
 *
 * The edges of retired instances mean that a dependent that a stopped deploy
 * did not reach, and that still uses a retired instance, is deleted before
 * that instance.
 *
 * Where edges form a loop, as they do for every cycle, a record is deleted
 * after the records that block its delete by `blocksDeleteOf`, and an edge in
 * state counts for more than an edge in code. A record that a dependent
 * still refers to is deleted by its provider regardless. See
 * `ResourceDeletion`.
 *
 * State cannot tell which instance of a record a dependent uses, so a loop
 * of records can hide an order of instances. Within a loop of the edges
 * that state records, a refused delete does not stop the others, and a
 * refused retired instance does not stop the delete of its record's current
 * instance. Each destroy then deletes what no other resource uses, and a
 * later destroy finishes.
 *
 * A delete that fails blocks the deletes of the records it depends on. Every
 * other delete runs, and destroy then throws for every failure and every
 * blocked record.
 *
 * When the AWS records are in several places, destroy deletes only those at
 * the current target, and then throws with the places that are left.
 */
export async function* destroy(
  step: DurableStep,
  opts: DurableWorkflowOptions,
): AsyncGenerator<any, void, any> {
  yield* withDeploymentHold(step, opts, async function* (step) {
    const scope = scopeStep(step, "notation:orphans");
    const persisted = yield* scope.run("list", () => opts.state.values());
    const { keep: elsewhere } = yield* holdAwsTarget(step, opts, {
      operation: "destroy",
      records: persisted,
    });
    const registry = workflowRegistry(opts);
    const resourceById = new Map(
      opts.resources.map((resource) => [resource.id, resource]),
    );
    const recordById = new Map(persisted.map((node) => [node.id, node]));

    const { swept, edgesById } = sweptRecords(
      persisted,
      new Set(resourceById.keys()),
    );
    for (const resource of opts.resources) {
      const record = recordById.get(resource.id);
      edgesById.set(resource.id, [
        ...getDependencyIds(resource),
        ...(record ? possibleEdges(record) : []),
        ...(edgesById.get(resource.id) ?? []),
      ]);
    }

    const kept = new Set(Object.keys(elsewhere));
    for (const node of persisted) {
      const resource = resourceById.get(node.id);
      if (!resource || resource.type === node.type) continue;
      if (resolveRecordClass(registry, node)) continue;
      const keptDependencies = keep(node, edgesById, kept);
      yield* warnUnregistered(scope, opts, node, keptDependencies, "destroy");
    }
    const orphanSteps = sweepSteps(
      swept.filter((record) => record.orphan),
      registry,
      edgesById,
      kept,
    );
    for (const sweep of orphanSteps) {
      if (sweep.Resource) continue;
      yield* warnUnregistered(
        scope,
        opts,
        sweep.node,
        sweep.keptDependencies,
        "destroy",
      );
    }

    const units = orderDestroyUnits(opts.resources);
    const unitOf = new Map<string, string>();
    for (const unit of units) {
      const [first] = unit.members;
      for (const member of unit.members) unitOf.set(member.id, first!.id);
    }
    const order = [
      ...orphanSteps.flatMap((sweep) =>
        sweep.Resource ? [sweep.node.id] : [],
      ),
      ...units.flatMap((unit) =>
        [...unit.members].reverse().map((member) => member.id),
      ),
    ];
    // The edges that state records. A record written before edges were
    // recorded takes the edges in code.
    const recordedById = new Map(
      persisted.map((node) => [
        node.id,
        [...recordedEdges(node, resourceById), ...retiredEdges(node)],
      ]),
    );
    const { ordered: deleted } = orderDeletes(
      order.filter((id) => !kept.has(id)),
      edgesById,
      createBlocksDelete(persisted, registry),
      new Map(
        persisted.map((node) => [
          node.id,
          [
            ...possibleEdges(node),
            ...(node.retired ?? []).flatMap((instance) => instance.dependsOn),
          ],
        ]),
      ),
    );

    const outcomes = yield* runDeleteGraph(
      step,
      opts,
      unblockLoops(
        buildDeleteGraph(deleted, edgesById, (id) => unitOf.get(id)),
        recordedById,
      ),
      async function* (id) {
        const resource = resourceById.get(id);
        if (resource) {
          yield* deleteResource(
            scopeStep(step, `notation:destroy:${encodeURIComponent(id)}`),
            resource,
            opts,
            "destroy",
          );
          return;
        }
        const node = recordById.get(id)!;
        yield* deleteResource(
          scope.scope(encodeURIComponent(id)),
          instantiateRecord(resolveRecordClass(registry, node)!, node),
          opts,
          "destroy",
        );
      },
    );
    throwIfFailed(
      outcomes,
      "destroy",
      "a resource that depends on them was not deleted",
    );
    for (const [id, indexes] of Object.entries(elsewhere)) {
      if (!indexes.length) continue;
      const node = recordById.get(id)!;
      const Resource = resolveRecordClass(registry, node);
      if (!Resource) throw new Error(`No provider for ${node.type} of ${id}`);
      yield* deleteRetiredOf(
        scopeStep(step, `notation:retired:${encodeURIComponent(id)}`),
        opts,
        instantiateRecord(Resource, node),
        Resource,
        indexes,
      );
    }
    if (Object.keys(elsewhere).length) {
      throw keptElsewhere(
        opts.state.deploymentId,
        (await opts.state.values()).filter(({ id }) =>
          Object.hasOwn(elsewhere, id),
        ),
        await opts.state.awsTarget(),
      );
    }
  });
}
