import { orderDeployUnits } from "../cycles";
import { keep, sweepSteps, sweptRecords } from "../orphan-sweep";
import { buildDeleteGraph } from "../delete-graph";
import { getDependencyIds } from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import { withDeploymentHold } from "./deployment-hold";
import {
  deleteResource,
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
 *    the resources in code in the reverse of their deploy order.
 * 4. Visit each record in the base order. Visit each record that has an edge
 *    to it first, then add the record to the delete order.
 * 5. Run the deletes as a graph, each after the deletes of the records that
 *    depend on it, and the members of a cycle one at a time in the delete
 *    order. Each delete deletes the retired instances of its record, then
 *    the record.
 *
 * The edges of retired instances mean that a dependent that a stopped deploy
 * did not reach, and that still uses a retired instance, is deleted before
 * that instance.
 *
 * An edge between members of one cycle is skipped, so a cycle is deleted in
 * the reverse of its order in deploy. A placeholder still refers to the
 * members deleted before it, so its provider must delete a resource that a
 * dependent in state refers to. See `ResourceDeletion`. Where edges form a
 * loop across deploy units, the record reached first in the base order is
 * deleted last.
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
    // An orphan is a unit of its own.
    const unitOfId = (id: string) => unitOf.get(id) ?? id;
    const dependentsById = new Map<string, string[]>();
    for (const dependent of order) {
      for (const id of new Set(edgesById.get(dependent))) {
        if (unitOfId(dependent) === unitOfId(id)) continue;
        dependentsById.set(id, [...(dependentsById.get(id) ?? []), dependent]);
      }
    }

    const deleted: string[] = [];
    const done = new Set<string>();
    const visit = (id: string) => {
      if (done.has(id) || kept.has(id)) return;
      done.add(id);
      for (const dependent of dependentsById.get(id) ?? []) visit(dependent);
      deleted.push(id);
    };
    for (const id of order) visit(id);

    const outcomes = yield* runDeleteGraph(
      step,
      opts,
      buildDeleteGraph(deleted, edgesById, (id) => unitOf.get(id)),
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
          await instantiateRecord(resolveRecordClass(registry, node)!, node),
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
