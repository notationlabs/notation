import type { ResourceClass } from "@notation/resource";
import type { StateNode } from "@notation/state";
import { createBlocksDelete } from "./delete-cascade";
import { buildDepthLevels } from "./dependency-graph";
import { possibleEdges } from "./plan";
import { resolveRecordClass, type ResourceRegistry } from "./resource-registry";

/**
 * A record that the sweep reaches. For an orphan, the sweep deletes its
 * retired instances and then the record. For a record in code, it deletes
 * only the retired instances.
 */
export type SweptRecord = { node: StateNode; orphan: boolean };

export type SweepStep = SweptRecord & {
  /**
   * True for a record in a cycle of edges, or that depends on one. The sweep
   * deletes these first, one at a time, in the order of `orderDeletes`.
   */
  unordered: boolean;
} & (
    | { Resource: ResourceClass<any, any, any> }
    | { Resource?: undefined; keptDependencies: string[] }
  );

/**
 * The steps of the sweep, in delete order: each record that it deletes or
 * deletes retired instances of, with its class, and each orphan whose class
 * isn't registered, with the resources that it keeps in place. A source's
 * record always has a class; see `resolveRecordClass`. A record that
 * `kept` holds, or that an orphan with no class depends on, is left out.
 * `kept` gains each resource that the sweep keeps.
 */
export function sweepSteps(
  swept: SweptRecord[],
  registry: ResourceRegistry,
  edgesById: Map<string, string[]>,
  kept: Set<string>,
): SweepStep[] {
  const steps: SweepStep[] = [];
  const blocksDelete = createBlocksDelete(
    swept.map(({ node }) => node),
    registry,
  );
  // Every record to keep is known before the first delete is listed. In a
  // cycle, the order can put a dependency of an orphan with no class before
  // the orphan.
  const keptDependencies = new Map(
    swept.flatMap(({ node, orphan }) =>
      orphan && !resolveRecordClass(registry, node)
        ? [[node.id, keep(node, edgesById, kept)] as const]
        : [],
    ),
  );
  for (const { unordered, ...record } of orderSweep(
    swept,
    edgesById,
    blocksDelete,
  )) {
    const { node } = record;
    const Resource = resolveRecordClass(registry, node);
    // An unregistered orphan is listed even when another orphan already
    // keeps it, so that the warnings name every type the sweep could not
    // delete. A record in code with no class is destroy's to warn about.
    if (!Resource) {
      if (!record.orphan) continue;
      steps.push({
        ...record,
        unordered,
        keptDependencies: keptDependencies.get(node.id)!,
      });
      continue;
    }
    if (!kept.has(node.id)) steps.push({ ...record, unordered, Resource });
  }
  return steps;
}

/**
 * The records that the sweep reaches, and the edges between them: the
 * orphans, and the records in code that list retired instances. An orphan
 * has its own edges and those of its retired instances. A record in code has
 * the edges of its retired instances, as its own edges belong to the
 * resource that replaced them.
 */
export function sweptRecords(
  records: StateNode[],
  inCode: ReadonlySet<string>,
): { swept: SweptRecord[]; edgesById: Map<string, string[]> } {
  const swept = records
    .filter((node) => !inCode.has(node.id) || node.retired?.length)
    .map((node) => ({ node, orphan: !inCode.has(node.id) }));
  return {
    swept,
    edgesById: new Map(
      swept.map(({ node, orphan }) => [node.id, sweptEdges(node, orphan)]),
    ),
  };
}

function sweptEdges(node: StateNode, orphan: boolean): string[] {
  const edges = new Set(orphan ? possibleEdges(node) : []);
  for (const instance of node.retired ?? []) {
    for (const id of instance.dependsOn) edges.add(id);
  }
  return [...edges].sort();
}

/**
 * Keeps `node` and the resources that it depends on, directly or through
 * each other, among those that `edgesById` holds edges for. Returns the
 * resources that it depends on.
 */
export function keep(
  node: StateNode,
  edgesById: Map<string, string[]>,
  kept: Set<string>,
): string[] {
  const keptDependencies = collectDependencies(node, edgesById);
  kept.add(node.id);
  for (const id of keptDependencies) kept.add(id);
  return keptDependencies;
}

function orderSweep(
  swept: SweptRecord[],
  edgesById: Map<string, string[]>,
  blocksDelete: (dependentId: string, dependencyId: string) => boolean,
): (SweptRecord & { unordered: boolean })[] {
  const byId = new Map(swept.map((record) => [record.node.id, record]));
  const { ordered, unordered } = orderDeletes(
    [...byId.keys()],
    edgesById,
    blocksDelete,
  );
  return ordered.map((id) => ({
    ...byId.get(id)!,
    unordered: unordered.has(id),
  }));
}

/**
 * Orders deletes so that each record is deleted before the records it
 * depends on. An edge to a record that `ids` doesn't hold is ignored.
 *
 * Records that form a loop, and the records that depend on them, cannot be
 * ordered by the edges alone, and are deleted first. Among them, each record
 * still comes after the records that depend on it, as far as the edges
 * allow. Where they form a loop, the record taken next is one that no
 * remaining record blocks the delete of. Its remaining dependents still refer
 * to it, and its provider deletes it regardless. See `ResourceDeletion`.
 *
 * `recordedEdgesById` holds the edges that state records, which exist in the
 * cloud. The other edges of `edgesById` come from code, and exist only if an
 * update reached the cloud. Where blocking edges form a loop, a record that
 * only an edge from code blocks is taken next.
 *
 * The order of `ids` breaks ties. It decides alone where the blocking edges
 * of state form a loop, which no order can delete.
 */
export function orderDeletes(
  ids: string[],
  edgesById: ReadonlyMap<string, readonly string[]>,
  blocksDelete: (dependentId: string, dependencyId: string) => boolean,
  recordedEdgesById: ReadonlyMap<string, readonly string[]> = edgesById,
): { ordered: string[]; unordered: Set<string> } {
  const { levels, unordered } = buildDepthLevels(
    ids,
    (id) => id,
    (id) => [...(edgesById.get(id) ?? [])],
  );
  const remaining = [...unordered];
  const dependentsOf = (id: string) =>
    remaining.filter(
      (dependent) =>
        dependent !== id && (edgesById.get(dependent) ?? []).includes(id),
    );
  const loop: string[] = [];
  while (remaining.length > 0) {
    const next =
      remaining.find((id) => dependentsOf(id).length === 0) ??
      remaining.find((id) =>
        dependentsOf(id).every((dependent) => !blocksDelete(dependent, id)),
      ) ??
      // Only destroy passes edges from code in `edgesById`. The sweep
      // passes no `recordedEdgesById`, which is then `edgesById`, so for
      // the sweep this finds what the search above found.
      remaining.find((id) =>
        dependentsOf(id).every(
          (dependent) =>
            !blocksDelete(dependent, id) ||
            !(recordedEdgesById.get(dependent) ?? []).includes(id),
        ),
      ) ??
      remaining[0]!;
    loop.push(next);
    remaining.splice(remaining.indexOf(next), 1);
  }
  return {
    ordered: [...loop, ...levels.reverse().flat()],
    unordered: new Set(unordered),
  };
}

function collectDependencies(
  node: StateNode,
  edgesById: Map<string, string[]>,
): string[] {
  const found = new Set<string>();
  const pending = [...(edgesById.get(node.id) ?? node.dependsOn ?? [])];
  while (pending.length > 0) {
    const id = pending.pop()!;
    const edges = edgesById.get(id);
    if (found.has(id) || id === node.id || !edges) continue;
    found.add(id);
    pending.push(...edges);
  }
  return [...found].sort();
}
