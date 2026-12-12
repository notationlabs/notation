/**
 * The cleanup graph: the deletes of deploy's orphan sweep and of destroy,
 * run as a `step.dag`.
 */
import type { DagNode } from "@notation/durable";
import {
  buildDeleteGraph,
  unblockLoops,
  type DeleteGraphNode,
} from "../delete-graph";
import { createBlocksDelete } from "../delete-cascade";
import { instanceDeleteGraph, keepInstances } from "../instance-deletes";
import { instanceExperiment, instanceGraph } from "../instances";
import { sweepSteps, sweptRecords } from "../orphan-sweep";
import { assertOrphanDeleteAllowed } from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import {
  DEFAULT_CONCURRENCY,
  settle,
  throwIfFailed,
  type NodeOutcome,
} from "./graph";
import {
  deleteInstance,
  deleteResource,
  deleteRetiredOf,
  instantiateRecord,
  warnUnregistered,
} from "./reconcile";
import { scopeStep } from "./step";
import type { DurableWorkflowOptions } from "./types";
import type { DurableStep } from "./sdk";

/**
 * Runs the deletes of `graph` as a `step.dag`, each after the deletes it
 * waits for. A delete whose operation fails returns the failure, and the
 * deletes of the records it depends on are blocked. Every other delete runs.
 * Returns the outcome of each delete, by record ID.
 */
export async function* runDeleteGraph(
  step: DurableStep,
  opts: Pick<DurableWorkflowOptions, "concurrency">,
  graph: DeleteGraphNode[],
  deleteRecord: (id: string) => AsyncGenerator<any, void, any>,
): AsyncGenerator<any, Map<string, NodeOutcome>, any> {
  // Every node captures this map, which rule 4 of `step.dag` allows only for
  // chained nodes. It is safe here because each node sets only its own
  // entry, and the map is read only after `step.dag` returns.
  const outcomes = new Map<string, NodeOutcome>();
  yield* step.dag(
    "notation:cleanup",
    (node) => {
      const nodes = new Map<string, DagNode<NodeOutcome>>();
      for (const { id, after } of graph) {
        const deps = after.map((earlier) => nodes.get(earlier.id)!);
        const run = async function* (
          results: NodeOutcome[],
        ): AsyncGenerator<any, NodeOutcome, any> {
          const blockedBy = after
            .filter(
              (earlier, index) =>
                earlier.blocks && results[index]!.status !== "done",
            )
            .map((earlier) => earlier.id);
          const outcome: NodeOutcome =
            blockedBy.length > 0
              ? { status: "blocked", after: blockedBy }
              : yield* settle(async function* () {
                  yield* deleteRecord(id);
                  return { status: "done" } as const;
                });
          outcomes.set(id, outcome);
          return outcome;
        };
        nodes.set(id, node(id, deps, run));
      }
      // `step.dag` records its result, and the outcomes contain errors, so
      // they are passed back through `outcomes` instead.
      return [];
    },
    { concurrency: opts.concurrency ?? DEFAULT_CONCURRENCY },
  );
  // In the order of the graph, not the order in which the nodes finished.
  return new Map(graph.map(({ id }) => [id, outcomes.get(id)!]));
}

/**
 * Deploy's cleanup: deletes the orphans and the retired instances, each
 * after the records that depend on it by the edges in state. For each record
 * that it reaches, the cleanup:
 *
 * 1. Deletes the retired instances that the record lists.
 * 2. Deletes the record and its resource, if the record is an orphan.
 *
 * The edges of a record in code are not used, as the resource in code uses
 * the replacement of each retired instance.
 *
 * Records whose edges form a loop, and the records that depend on them,
 * cannot be ordered. They are deleted first, one at a time, in storage
 * order. Within a loop, a refused delete does not stop a later one that it
 * blocks by `blocksDeleteOf`, as the provider refuses that later delete
 * while it is in use. State cannot tell which instance of a record a
 * dependent uses, so a loop of records can hide an order of instances, and
 * each deploy then deletes the instances that no other resource uses.
 *
 * A state node whose type has no registry entry is left in place and surfaced
 * as a warning, because deleting it would need a resource class we cannot
 * resolve. Every orphan or retired instance it depends on is left in place
 * too, and the warning names them. A source's record needs no class, and is
 * always deleted.
 *
 * A delete that fails blocks the deletes of the records it depends on. The
 * other deletes run, and the cleanup then throws for every failure.
 */
export async function* cleanup(
  step: DurableStep,
  opts: DurableWorkflowOptions,
): AsyncGenerator<any, void, any> {
  if (instanceExperiment.edges !== "record") {
    yield* cleanupInstances(step, opts);
    return;
  }
  const scope = scopeStep(step, "notation:orphans");
  const resourceById = new Map(
    opts.resources.map((resource) => [resource.id, resource]),
  );
  const persisted = yield* scope.run("list", () => opts.state.values());
  const registry = workflowRegistry(opts);
  const { swept, edgesById } = sweptRecords(
    persisted,
    new Set(resourceById.keys()),
  );

  const steps = sweepSteps(swept, registry, edgesById, new Set());
  for (const sweep of steps) {
    if (sweep.Resource) continue;
    yield* warnUnregistered(
      scope,
      opts,
      sweep.node,
      sweep.keptDependencies,
      "deploy",
    );
  }
  const deletes = new Map(
    steps.flatMap((sweep) => (sweep.Resource ? [[sweep.node.id, sweep]] : [])),
  );
  // Inside a loop, a wait on an edge that blocks the delete adds nothing:
  // the provider refuses that delete while the earlier record uses it.
  const graph = unblockLoops(
    buildDeleteGraph([...deletes.keys()], edgesById, (id) =>
      deletes.get(id)!.unordered ? "unordered" : undefined,
    ),
    edgesById,
    createBlocksDelete(persisted, registry),
  );

  const outcomes = yield* runDeleteGraph(
    step,
    opts,
    graph,
    async function* (id) {
      const { node, orphan, Resource } = deletes.get(id)!;
      if (!orphan) {
        yield* deleteRetiredOf(
          scopeStep(step, `notation:retired:${encodeURIComponent(id)}`),
          opts,
          resourceById.get(id)!,
          Resource!,
        );
        return;
      }
      // Repeats the check of notation:validate, because the record may have
      // changed since validate ran before the hold.
      assertOrphanDeleteAllowed(registry, node);
      yield* deleteResource(
        scope.scope(encodeURIComponent(id)),
        instantiateRecord(Resource!, node),
        opts,
        "deploy",
      );
    },
  );
  throwIfFailed(
    outcomes,
    "deploy",
    "an orphan or retired instance that depends on them was not deleted",
  );
}

/**
 * `cleanup` over instances: deletes the retired instances and the instances
 * of the orphans, each after the instances that use it. The current
 * instance of a resource in code is not deleted, and uses the instances
 * that it was applied with, which are current.
 */
async function* cleanupInstances(
  step: DurableStep,
  opts: DurableWorkflowOptions,
): AsyncGenerator<any, void, any> {
  const scope = scopeStep(step, "notation:orphans");
  const resourceById = new Map(
    opts.resources.map((resource) => [resource.id, resource]),
  );
  const persisted = yield* scope.run("list", () => opts.state.values());
  const recordById = new Map(persisted.map((node) => [node.id, node]));
  const registry = workflowRegistry(opts);
  const graph = instanceGraph(persisted, registry, resourceById);
  const targets = graph.all.filter(
    ({ recordId, generation }) =>
      generation !== "current" || !resourceById.has(recordId),
  );
  const { kept, keptBy } = keepInstances(
    persisted.filter(
      (node) => !resourceById.has(node.id) && !resolveRecordClass(registry, node),
    ),
    targets,
    graph,
  );
  for (const [id, dependencies] of keptBy) {
    yield* warnUnregistered(
      scope,
      opts,
      recordById.get(id)!,
      dependencies,
      "deploy",
    );
  }
  const instanceById = new Map(targets.map((target) => [target.id, target]));
  const outcomes = yield* runDeleteGraph(
    step,
    opts,
    instanceDeleteGraph(
      targets.filter(({ id }) => !kept.has(id)),
      graph,
      { chainLoops: true },
    ),
    async function* (id) {
      const { recordId, generation, key } = instanceById.get(id)!;
      const node = recordById.get(recordId)!;
      const resource = resourceById.get(recordId);
      if (!resource) assertOrphanDeleteAllowed(registry, node);
      yield* deleteInstance(
        scopeStep(
          step,
          `notation:cleanup:${encodeURIComponent(recordId)}:${generation}`,
          `cleanup:${generation}`,
        ),
        resource ?? instantiateRecord(resolveRecordClass(registry, node)!, node),
        opts,
        "deploy",
        key,
      );
    },
  );
  throwIfFailed(
    byRecord(outcomes, (id) => instanceById.get(id)!.recordId),
    "deploy",
    "an orphan or retired instance that depends on them was not deleted",
  );
}

/** The outcome of each record: the first of its instances that is not done. */
export function byRecord(
  outcomes: ReadonlyMap<string, NodeOutcome>,
  recordOf: (id: string) => string,
): Map<string, NodeOutcome> {
  const result = new Map<string, NodeOutcome>();
  for (const [id, outcome] of outcomes) {
    const record = recordOf(id);
    const known = result.get(record);
    const named: NodeOutcome =
      outcome.status === "blocked"
        ? { ...outcome, after: [...new Set(outcome.after.map(recordOf))] }
        : outcome;
    if (
      !known ||
      known.status === "done" ||
      (known.status === "blocked" && named.status === "failed")
    ) {
      result.set(record, named);
    }
  }
  return result;
}
