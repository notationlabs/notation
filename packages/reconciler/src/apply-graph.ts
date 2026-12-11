/**
 * The apply graph: the nodes in which deploy creates, updates and replaces
 * the resources in code, and the edges between them. It is built before any
 * node runs, from code and from the state records at the start of the
 * deploy, so that each delivery of a deploy builds the same graph.
 */
import type { BaseResource } from "@notation/resource";
import type { StateNode } from "@notation/state";
import { isCycle, remainingDependencies, type DeployUnit } from "./cycles";
import { createBlocksDelete } from "./delete-cascade";
import { getDependencyIds, recordedEdges, retiredEdges } from "./plan";
import type { ResourceRegistry } from "./resource-registry";

/**
 * What a node does for its resource or record:
 *
 * - `decide`: reads, and decides create, update, replace or noop.
 * - `replace-delete`: deletes the resource, if `decide` chose a delete-first
 *   replace.
 * - `apply`: creates, updates, or creates the replacement. For a
 *   placeholder of a cycle, it acts only to create it without its
 *   contributions, or to replace it.
 * - `full`: updates a placeholder with its full params, once the other
 *   members of its cycle are applied.
 * - `del-for`: deletes a record that blocks the delete of `replaced`, if the
 *   `decide` of `replaced` chose a delete-first replace. With
 *   `retiredOnly`, deletes only the record's retired instances.
 */
export type ApplyNodeKind =
  "decide" | "replace-delete" | "apply" | "full" | "del-for";

/**
 * How the failure of an earlier node reaches a later one:
 *
 * - `dependency`: the resource of the later node depends on the earlier one
 *   in code, so the later node is blocked, unless this deploy deleted its
 *   resource.
 * - `sequence`: the later node does not act.
 * - `ordering`: the later node runs, and acts on the state that it finds.
 */
export type ApplyEdgeKind = "dependency" | "sequence" | "ordering";

export type ApplyGraphNode = {
  id: string;
  kind: ApplyNodeKind;
  /** The resource, or the record, that the node changes. */
  resourceId: string;
  /** For `del-for`: the resource whose delete the record blocks. */
  replaced?: string;
  /**
   * For `del-for`: the record is applied before `replaced` is decided, so
   * its own edges are the edges in code, and only its retired instances can
   * still block the delete.
   */
  retiredOnly?: boolean;
  after: { id: string; kind: ApplyEdgeKind }[];
};

export type ApplyGraph = {
  /** Each node comes after every node it waits for. */
  nodes: ApplyGraphNode[];
  /**
   * By the ID of a resource in code, the records that block its delete, in
   * storage order. A delete-first replace of the resource deletes them
   * first.
   */
  cascades: Map<string, { id: string; retiredOnly: boolean }[]>;
};

/** The ID of a node, unique within a graph. */
export function applyNodeId(
  kind: ApplyNodeKind,
  resourceId: string,
  replaced?: string,
): string {
  const ids = [resourceId, ...(replaced === undefined ? [] : [replaced])];
  return [kind, ...ids.map(encodeURIComponent)].join(":");
}

/**
 * Builds the apply graph. For each resource X in code:
 *
 * - `X:decide` waits for the node after which each code dependency of X has
 *   its output: a placeholder's `full` node, or its `apply` node for a
 *   member of its cycle. A placeholder's `decide` waits only for the
 *   dependencies that its params without contributions keep.
 * - `X:replace-delete` and `X:apply` follow, and `X:full` for a
 *   placeholder, after the `apply` of every other member of its cycle.
 *
 * For each record D that blocks the delete of a resource Y that has a
 * record, by its edges in state or those of its retired instances, through
 * other such records, there is a node `D:del-for-Y`. It comes after
 * `Y:decide` and after the nodes `E:del-for-Y` of the records E that block
 * D, and `Y:replace-delete` comes after it. When D is applied before
 * `Y:decide`, it has its edges in code by then, so the node deletes only its
 * retired instances, after `D:apply`. Otherwise `D:decide` comes after it.
 *
 * The delete nodes of each record are chained, and so are the resources in
 * each of `chains`, each from its last node to the next one's `decide`. Each
 * chain follows a topological order of the graph without the chains.
 * Throws if the graph has a cycle.
 */
export function buildApplyGraph(opts: {
  units: DeployUnit[];
  records: StateNode[];
  registry: ResourceRegistry;
  /** Groups of resource IDs whose nodes must not run at the same time. */
  chains?: string[][];
}): ApplyGraph {
  const { units, records, registry } = opts;
  const resources = units.flatMap((unit) => unit.members);
  const resourceById = new Map(resources.map((r) => [r.id, r]));
  const inCode = new Set(resources);
  const unitOf = new Map<BaseResource, DeployUnit>();
  for (const unit of units) {
    for (const member of unit.members) unitOf.set(member, unit);
  }
  const isPlaceholder = (resource: BaseResource) =>
    unitOf.get(resource)!.placeholders.includes(resource);

  const nodes = new Map<string, ApplyGraphNode>();
  const add = (
    kind: ApplyNodeKind,
    resourceId: string,
    after: ApplyGraphNode["after"],
    extra: Partial<ApplyGraphNode> = {},
  ) => {
    const node: ApplyGraphNode = {
      id: applyNodeId(kind, resourceId, extra.replaced),
      kind,
      resourceId,
      ...extra,
      after,
    };
    nodes.set(node.id, node);
    return node;
  };
  const after = (id: string, kind: ApplyEdgeKind) => ({ id, kind });
  // The node after which `dependency` has the output that `reader` takes.
  const outputNode = (dependency: BaseResource, reader: BaseResource) =>
    isPlaceholder(dependency) && unitOf.get(dependency) !== unitOf.get(reader)
      ? applyNodeId("full", dependency.id)
      : applyNodeId("apply", dependency.id);
  const lastNode = (resource: BaseResource) =>
    applyNodeId(isPlaceholder(resource) ? "full" : "apply", resource.id);

  for (const unit of units) {
    const members = new Set(unit.members);
    for (const resource of unit.members) {
      const dependencies = (
        isPlaceholder(resource)
          ? remainingDependencies(resource, members)
          : resource.getDependencies()
      ).filter(
        (dependency) => dependency !== resource && inCode.has(dependency),
      );
      const decide = add(
        "decide",
        resource.id,
        unique(dependencies.map((d) => outputNode(d, resource))).map((id) =>
          after(id, "dependency"),
        ),
      );
      const replaceDelete = add("replace-delete", resource.id, [
        after(decide.id, "sequence"),
      ]);
      add("apply", resource.id, [
        after(decide.id, "sequence"),
        after(replaceDelete.id, "sequence"),
      ]);
    }
    if (!isCycle(unit)) continue;
    for (const placeholder of unit.placeholders) {
      add("full", placeholder.id, [
        after(applyNodeId("apply", placeholder.id), "sequence"),
        ...unit.members
          .filter((member) => member !== placeholder)
          .map((member) =>
            after(applyNodeId("apply", member.id), "dependency"),
          ),
      ]);
    }
  }

  const cascades = new Map<string, { id: string; retiredOnly: boolean }[]>();
  const recordById = new Map(records.map((node) => [node.id, node]));
  const blocksDelete = createBlocksDelete(records, registry);
  const stateEdges = new Map(
    records.map((node) => [
      node.id,
      [...recordedEdges(node, resourceById), ...retiredEdges(node)],
    ]),
  );
  // The records that block a delete are deleted first only by the graph, so
  // only a record can start a cascade or be in one.
  for (const replaced of resources) {
    if (!recordById.has(replaced.id)) continue;
    const applied = appliedBefore(nodes, applyNodeId("decide", replaced.id));
    const edgesAt = (id: string): string[] => {
      const edges = stateEdges.get(id) ?? [];
      const resource = resourceById.get(id);
      // A record applied before the decision has its edges in code, and
      // its old edges can remain on a retired instance.
      return applied.has(id) && resource
        ? [...edges, ...getDependencyIds(resource)]
        : edges;
    };
    const blocks = (dependent: string, dependency: string) =>
      edgesAt(dependent).includes(dependency) &&
      blocksDelete(dependent, dependency);

    const found = new Set<string>();
    const pending = [replaced.id];
    while (pending.length > 0) {
      const dependency = pending.pop()!;
      for (const { id } of records) {
        if (id === replaced.id || found.has(id)) continue;
        if (!blocks(id, dependency)) continue;
        found.add(id);
        pending.push(id);
      }
    }
    const cascade = records
      .filter(({ id }) => found.has(id))
      .map(({ id }) => ({
        id,
        retiredOnly: applied.has(id) && resourceById.has(id),
      }));
    if (cascade.length === 0) continue;
    cascades.set(replaced.id, cascade);

    const decide = applyNodeId("decide", replaced.id);
    const replaceDelete = nodes.get(
      applyNodeId("replace-delete", replaced.id),
    )!;
    for (const { id, retiredOnly } of cascade) {
      const node = add(
        "del-for",
        id,
        [
          after(decide, "sequence"),
          ...cascade
            .filter((other) => other.id !== id && blocks(other.id, id))
            .map((other) =>
              after(applyNodeId("del-for", other.id, replaced.id), "sequence"),
            ),
          ...(retiredOnly ? [after(applyNodeId("apply", id), "sequence")] : []),
        ],
        { replaced: replaced.id, ...(retiredOnly ? { retiredOnly } : {}) },
      );
      replaceDelete.after.push(after(node.id, "sequence"));
      const resource = resourceById.get(id);
      if (retiredOnly || !resource) continue;
      nodes
        .get(applyNodeId("decide", id))!
        .after.push(after(node.id, "ordering"));
      if (isPlaceholder(resource)) {
        nodes
          .get(applyNodeId("full", id))!
          .after.push(after(node.id, "ordering"));
      }
    }
  }

  // The delete nodes of each record, one at a time.
  const deletesOf = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (node.kind !== "del-for") continue;
    deletesOf.set(node.resourceId, [
      ...(deletesOf.get(node.resourceId) ?? []),
      node.id,
    ]);
  }
  chain(
    nodes,
    [...deletesOf.values()].map((ids) => ids.map((id) => [id, id])),
  );
  // The resources of each chain, one at a time, from the last node of one
  // to the decide node of the next.
  chain(
    nodes,
    (opts.chains ?? []).map((ids) =>
      ids.flatMap((id) => {
        const resource = resourceById.get(id);
        if (!resource) return [];
        return [[applyNodeId("decide", id), lastNode(resource)]];
      }),
    ),
  );

  const order = topologicalOrder(nodes);
  if (!order) {
    throw new Error(
      `The apply graph has a cycle: ${findCycle(nodes).join(" -> ")}. This is a bug in the reconciler.`,
    );
  }
  return { nodes: order.map((id) => nodes.get(id)!), cascades };
}

/**
 * Chains each list of `[first, last]` node pairs: the first node of each
 * pair waits for the last node of the pair before it, by a topological order
 * of the first nodes in the graph as it is before any chain is added.
 */
function chain(
  nodes: Map<string, ApplyGraphNode>,
  lists: [first: string, last: string][][],
): void {
  if (lists.every((list) => list.length < 2)) return;
  const order = topologicalOrder(nodes);
  if (!order) return;
  const rank = new Map(order.map((id, index) => [id, index]));
  for (const list of lists) {
    const sorted = [...list].sort(([a], [b]) => rank.get(a)! - rank.get(b)!);
    for (let index = 1; index < sorted.length; index += 1) {
      const [, previous] = sorted[index - 1]!;
      const [next] = sorted[index]!;
      const node = nodes.get(next)!;
      if (!node.after.some(({ id }) => id === previous)) {
        node.after.push({ id: previous, kind: "ordering" });
      }
    }
  }
}

/**
 * The resources whose `apply` or `full` node `id` waits for, directly or
 * through other nodes.
 */
function appliedBefore(
  nodes: Map<string, ApplyGraphNode>,
  id: string,
): Set<string> {
  const seen = new Set<string>();
  const pending = [id];
  const applied = new Set<string>();
  while (pending.length > 0) {
    for (const { id: earlier } of nodes.get(pending.pop()!)?.after ?? []) {
      if (seen.has(earlier)) continue;
      seen.add(earlier);
      pending.push(earlier);
      const node = nodes.get(earlier);
      if (node && (node.kind === "apply" || node.kind === "full")) {
        applied.add(node.resourceId);
      }
    }
  }
  return applied;
}

/**
 * The IDs of the nodes, each after the nodes it waits for, and otherwise in
 * the order they were added. Undefined when the nodes form a cycle.
 */
function topologicalOrder(
  nodes: Map<string, ApplyGraphNode>,
): string[] | undefined {
  const position = new Map([...nodes.keys()].map((id, index) => [id, index]));
  const waiting = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const earlier = unique(node.after.map(({ id }) => id));
    waiting.set(node.id, earlier.length);
    for (const id of earlier) {
      dependents.set(id, [...(dependents.get(id) ?? []), node.id]);
    }
  }
  const ready = [...nodes.keys()].filter((id) => waiting.get(id) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => position.get(a)! - position.get(b)!);
    const id = ready.shift()!;
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const left = waiting.get(dependent)! - 1;
      waiting.set(dependent, left);
      if (left === 0) ready.push(dependent);
    }
  }
  return order.length === nodes.size ? order : undefined;
}

/** A cycle of nodes, for the error that reports one. */
function findCycle(nodes: Map<string, ApplyGraphNode>): string[] {
  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];
  const visit = (id: string): string[] | undefined => {
    state.set(id, "open");
    stack.push(id);
    for (const { id: earlier } of nodes.get(id)?.after ?? []) {
      if (state.get(earlier) === "open") {
        return [...stack.slice(stack.indexOf(earlier)), earlier];
      }
      if (!state.has(earlier)) {
        const found = visit(earlier);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, "done");
    return undefined;
  };
  for (const id of nodes.keys()) {
    if (state.has(id)) continue;
    const found = visit(id);
    if (found) return found;
  }
  return [];
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
