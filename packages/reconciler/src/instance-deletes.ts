/**
 * The deletes of deploy's cleanup and of destroy over the instances that
 * state records, in place of the records. See `instanceGraph`.
 */
import type { StateNode } from "@notation/state";
import {
  buildDeleteGraph,
  unblockLoops,
  type DeleteGraphNode,
} from "./delete-graph";
import type { InstanceGraph, RecordedInstance } from "./instances";
import { orderDeletes } from "./orphan-sweep";

/** EXPERIMENT: whether a refused delete in a loop stops the others. */
const unblocks = process.env.UNBLOCK_LOOPS !== "0";

/**
 * The instances to delete, in the base order `targets`, as a graph. Each
 * comes after the instances that use it. `codeEdges` adds, for a current
 * instance, the edges in code, to the current instances. Deletes of the
 * same record, and of the same chain, run one at a time.
 */
export function instanceDeleteGraph(
  targets: RecordedInstance[],
  graph: InstanceGraph,
  {
    codeEdges = () => [],
    chainOf = () => undefined,
    chainLoops = false,
    unblockAll = false,
  }: {
    codeEdges?: (recordId: string) => readonly string[];
    chainOf?: (recordId: string) => string | undefined;
    chainLoops?: boolean;
    /** Every wait in a loop only orders, and not only a blocking one. */
    unblockAll?: boolean;
  } = {},
): DeleteGraphNode[] {
  const byId = new Map(targets.map((instance) => [instance.id, instance]));
  const recorded = new Map<string, string[]>();
  const edges = new Map<string, string[]>();
  for (const user of targets) {
    const used = targets.filter(
      (other) => other.recordId !== user.recordId && graph.uses(user, other),
    );
    recorded.set(user.id, used.map(({ id }) => id));
    const declared =
      user.generation === "current"
        ? codeEdges(user.recordId).flatMap((id) =>
            (graph.byRecord.get(id) ?? []).filter(
              (other) => other.generation === "current" && byId.has(other.id),
            ),
          )
        : [];
    edges.set(user.id, [
      ...new Set([...used, ...declared].map(({ id }) => id)),
    ]);
  }
  const blocks = (user: string, used: string) =>
    graph.blocksType(byId.get(user)!.recordId, byId.get(used)!.recordId);
  const { ordered, unordered } = orderDeletes(
    targets.map(({ id }) => id),
    edges,
    blocks,
    recorded,
  );
  const built = buildDeleteGraph(ordered, edges, (id) =>
    chainLoops && unordered.has(id)
      ? "unordered"
      : chainOf(byId.get(id)!.recordId),
  );
  // Each delete writes its record, so those of a record are chained.
  const last = new Map<string, string>();
  const nodeById = new Map(built.map((node) => [node.id, node]));
  for (const id of ordered) {
    const { recordId } = byId.get(id)!;
    const previous = last.get(recordId);
    const { after } = nodeById.get(id)!;
    if (previous && !after.some((edge) => edge.id === previous)) {
      after.push({ id: previous, blocks: false });
    }
    last.set(recordId, id);
  }
  if (!unblocks) return built;
  return unblockLoops(built, recorded, unblockAll ? undefined : blocks);
}

/**
 * The instances that stay in place: those of the records in `unregistered`,
 * and every instance that they use, directly or through each other. Returns
 * the resources that each unregistered record keeps.
 */
export function keepInstances(
  unregistered: StateNode[],
  targets: RecordedInstance[],
  graph: InstanceGraph,
): { kept: Set<string>; keptBy: Map<string, string[]> } {
  const kept = new Set<string>();
  const keptBy = new Map<string, string[]>();
  for (const node of unregistered) {
    const found = new Set<RecordedInstance>(
      targets.filter(({ recordId }) => recordId === node.id),
    );
    for (const user of found) {
      for (const used of targets) if (graph.uses(user, used)) found.add(used);
    }
    for (const { id } of found) kept.add(id);
    keptBy.set(
      node.id,
      [...new Set([...found].map(({ recordId }) => recordId))]
        .filter((id) => id !== node.id)
        .sort(),
    );
  }
  return { kept, keptBy };
}

