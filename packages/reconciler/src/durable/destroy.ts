import { orderDeployUnits } from "../cycles";
import { createBlocksDelete } from "../delete-cascade";
import { keep, orderDeletes, sweepSteps, sweptRecords } from "../orphan-sweep";
import { instanceDeleteGraph, keepInstances } from "../instance-deletes";
import { instanceExperiment, instanceGraph } from "../instances";
import { buildDeleteGraph, unblockLoops } from "../delete-graph";
import { getDependencyIds, recordedEdges, retiredEdges } from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import { withDeploymentHold } from "./deployment-hold";
import {
  deleteInstance,
  deleteResource,
  instantiateRecord,
  warnUnregistered,
} from "./reconcile";
import { byRecord, runDeleteGraph } from "./cleanup";
import { throwIfFailed } from "./graph";
import { scopeStep } from "./step";
import type { StateNode } from "@notation/state";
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
 *    the resources in code in the reverse of their deploy order.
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
 */
export async function* destroy(
  step: DurableStep,
  opts: DurableWorkflowOptions,
): AsyncGenerator<any, void, any> {
  yield* withDeploymentHold(step, opts, async function* (step) {
    const scope = scopeStep(step, "notation:orphans");
    const persisted = yield* scope.run("list", () => opts.state.values());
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
      edgesById.set(resource.id, [
        ...getDependencyIds(resource),
        ...(recordById.get(resource.id)?.dependsOn ?? []),
        ...(edgesById.get(resource.id) ?? []),
      ]);
    }

    if (instanceExperiment.edges !== "record") {
      yield* destroyInstances(step, opts, persisted);
      return;
    }

    const kept = new Set<string>();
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

    const units = orderDeployUnits(opts.resources).reverse();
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
            ...(node.dependsOn ?? []),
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
  });
}

/** `destroy` over instances. See `cleanupInstances`. */
async function* destroyInstances(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  persisted: StateNode[],
): AsyncGenerator<any, void, any> {
  const scope = scopeStep(step, "notation:orphans");
  const registry = workflowRegistry(opts);
  const resourceById = new Map(
    opts.resources.map((resource) => [resource.id, resource]),
  );
  const recordById = new Map(persisted.map((node) => [node.id, node]));
  const graph = instanceGraph(persisted, registry, resourceById);
  const units = orderDeployUnits(opts.resources).reverse();
  const unitOf = new Map<string, string>();
  for (const unit of units) {
    for (const member of unit.members) unitOf.set(member.id, unit.members[0]!.id);
  }
  const base = [
    ...persisted.filter(({ id }) => !resourceById.has(id)).map(({ id }) => id),
    ...units.flatMap((unit) => [...unit.members].reverse().map(({ id }) => id)),
  ];
  const targets = base.flatMap((id) => graph.byRecord.get(id) ?? []);
  const { kept, keptBy } = keepInstances(
    persisted.filter((node) => !resolveRecordClass(registry, node)),
    targets,
    graph,
  );
  for (const [id, dependencies] of keptBy) {
    yield* warnUnregistered(
      scope,
      opts,
      recordById.get(id)!,
      dependencies,
      "destroy",
    );
  }
  const instanceById = new Map(targets.map((target) => [target.id, target]));
  const outcomes = yield* runDeleteGraph(
    step,
    opts,
    instanceDeleteGraph(
      targets.filter(({ id }) => !kept.has(id)),
      graph,
      {
        codeEdges: (id) =>
          resourceById.has(id) ? getDependencyIds(resourceById.get(id)!) : [],
        chainOf: (id) => unitOf.get(id),
        unblockAll: true,
      },
    ),
    async function* (id) {
      const { recordId, generation, key } = instanceById.get(id)!;
      const node = recordById.get(recordId)!;
      yield* deleteInstance(
        scopeStep(
          step,
          `notation:destroy:${encodeURIComponent(recordId)}:${generation}`,
          `destroy:${generation}`,
        ),
        resourceById.get(recordId) ??
          instantiateRecord(resolveRecordClass(registry, node)!, node),
        opts,
        "destroy",
        key,
      );
    },
  );
  throwIfFailed(
    byRecord(outcomes, (id) => instanceById.get(id)!.recordId),
    "destroy",
    "a resource that depends on them was not deleted",
  );
}
