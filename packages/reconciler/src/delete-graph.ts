import { findStronglyConnected } from "./cycles";

/** A delete in the graph that `buildDeleteGraph` makes. */
export type DeleteGraphNode = {
  id: string;
  /**
   * The deletes that must finish before this one starts. `blocks` is true
   * when the earlier record depends on this one, so that this record is
   * kept if the earlier delete fails or is blocked. Otherwise the edge only
   * orders the two deletes.
   */
  after: { id: string; blocks: boolean }[];
};

/**
 * Turns a delete order into a graph, so that deletes that don't depend on
 * each other can run at the same time.
 *
 * `order` is the order in which the caller would delete the records one at a
 * time, and comes from the caller's own tie-breaks for records whose edges
 * form a loop. Each delete waits for:
 *
 * - The deletes of the records that depend on it by `edgesById`, if they
 *   come earlier in `order`. An edge that points back in `order` is part of
 *   a loop that the order has already broken, and is left out.
 * - The delete just before it in `order` that has the same `chainOf` key.
 *   The members of a chain are deleted one at a time, in `order`.
 *
 * Every edge of the graph points forward in `order`, so the graph has no
 * cycle.
 */
export function buildDeleteGraph(
  order: readonly string[],
  edgesById: ReadonlyMap<string, readonly string[]>,
  chainOf: (id: string) => string | undefined = () => undefined,
): DeleteGraphNode[] {
  const position = new Map(order.map((id, index) => [id, index]));
  const dependentsById = new Map<string, Set<string>>();
  for (const dependent of order) {
    for (const id of edgesById.get(dependent) ?? []) {
      if (id === dependent || !position.has(id)) continue;
      if (!dependentsById.has(id)) dependentsById.set(id, new Set());
      dependentsById.get(id)!.add(dependent);
    }
  }

  const lastInChain = new Map<string, string>();
  return order.map((id) => {
    const after = new Map<string, boolean>();
    for (const dependent of dependentsById.get(id) ?? []) {
      if (position.get(dependent)! < position.get(id)!)
        after.set(dependent, true);
    }
    const chain = chainOf(id);
    if (chain !== undefined) {
      const previous = lastInChain.get(chain);
      if (previous !== undefined && !after.has(previous)) {
        after.set(previous, false);
      }
      lastInChain.set(chain, id);
    }
    return {
      id,
      after: [...after]
        .sort(([a], [b]) => position.get(a)! - position.get(b)!)
        .map(([id, blocks]) => ({ id, blocks })),
    };
  });
}

/**
 * Makes the waits between records of the same loop of `recordedById`
 * ordering-only, for each pair that `unblocks` accepts, by default every
 * pair. State cannot tell which instance of a record a dependent uses, so a
 * loop of records can hide an order of instances. A delete in the loop that
 * the provider refuses then does not stop the others, and each run deletes
 * the instances that no other resource uses.
 *
 * The loops come from `recordedById`, the edges that state records, and
 * not from the edges in code. An edge in code that no update reached the
 * cloud with could otherwise join two records in a loop, and make a wait
 * for a real dependency ordering-only.
 */
export function unblockLoops(
  graph: DeleteGraphNode[],
  recordedById: ReadonlyMap<string, readonly string[]>,
  unblocks: (earlier: string, later: string) => boolean = () => true,
): DeleteGraphNode[] {
  const ids = graph.map(({ id }) => id);
  const present = new Set(ids);
  const loopOf = new Map<string, number>();
  findStronglyConnected(ids, (id) =>
    (recordedById.get(id) ?? []).filter((other) => present.has(other)),
  ).forEach((component, index) => {
    for (const id of component) loopOf.set(id, index);
  });
  return graph.map(({ id, after }) => ({
    id,
    after: after.map((earlier) => ({
      ...earlier,
      blocks:
        earlier.blocks &&
        (loopOf.get(earlier.id) !== loopOf.get(id) ||
          !unblocks(earlier.id, id)),
    })),
  }));
}
