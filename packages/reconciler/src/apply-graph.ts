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
 * - `obtain`: gets the value of each credential of the resource that the
 *   operation of `consumer` receives and that deploy does not hold, after
 *   the `decide` of `consumer`. It rotates the credential, which writes the
 *   resource's record, or loads the value of a source.
 * - `refresh`: updates the resource, a consumer of `producer`, when its
 *   record holds an older version of a credential of `producer` than the
 *   one that `obtain` of `producer` at `consumer` left.
 */
export type ApplyNodeKind =
  | "decide"
  | "replace-delete"
  | "apply"
  | "full"
  | "del-for"
  | "obtain"
  | "refresh";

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
  /**
   * For `obtain`: the consumer whose operation receives the credentials.
   * For `refresh`: the consumer whose `obtain` node it follows.
   */
  consumer?: string;
  /** For `refresh`: the resource whose credentials it takes. */
  producer?: string;
  /**
   * For `refresh`: `consumer`'s `obtain` node is the last one of `producer`
   * that the resource's own nodes wait for, so they took the version that
   * it left. The node reads the record even when that `obtain` node rotated
   * nothing, for an operation that a redelivery took from the journal with
   * an older version.
   */
  taken?: boolean;
  after: { id: string; kind: ApplyEdgeKind }[];
};

/**
 * The resources in code that take a credential of `producer`. `rotates` is
 * set when an `obtain` node can rotate one of them, so that earlier
 * consumers need a `refresh` node.
 */
export type CredentialConsumers = {
  producer: string;
  consumers: string[];
  rotates: boolean;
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

/**
 * The ID of a node, unique within a graph: its kind, its resource, and the
 * other resources that tell apart the nodes of that kind for the resource.
 */
export function applyNodeId(
  kind: ApplyNodeKind,
  resourceId: string,
  ...others: string[]
): string {
  return [kind, ...[resourceId, ...others].map(encodeURIComponent)].join(":");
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
 * For each producer P of `credentials` and its consumers C1 to Cn, in a
 * topological order of the graph without these edges:
 *
 *     Ci-1:apply ─▶ Ci:decide ─▶ P:obtain@Ci ─▶ Ci:replace-delete, Ci:apply
 *
 * `Ci:decide` waits for the last node of the consumer before it, as it reads
 * the version of P's credential that an earlier `obtain` node can change.
 * `P:obtain@Ci` waits for the last node of every earlier consumer, so that
 * it knows whether one of them failed. When P can rotate, `Ck:refresh@Ci`
 * follows `P:obtain@Ci` and the last node of `Ck`, for each k up to i whose
 * last node does not wait for `P:obtain@Ci`, and for the last `obtain` node
 * that it does wait for: its own, or for a placeholder's full node, that of
 * a later member of its cycle. A consumer that takes P's credential only
 * through a contribution that its first node leaves out, as a placeholder
 * of P's cycle does, has no `obtain` node: its decide comes before P is
 * applied.
 *
 * The nodes of each resource other than its decide, replace-delete, apply
 * and full nodes write its record, and are chained: its `del-for`, its
 * `obtain` and its `refresh` nodes. Each chain follows a topological order
 * of the graph as it is before the chain is added. Throws if the graph has a
 * cycle.
 */
export function buildApplyGraph(opts: {
  units: DeployUnit[];
  records: StateNode[];
  registry: ResourceRegistry;
  /** The consumers of the credentials of each producer in code. */
  credentials?: CredentialConsumers[];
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
    const others = [extra.replaced, extra.producer, extra.consumer].filter(
      (id): id is string => id !== undefined,
    );
    const node: ApplyGraphNode = {
      id: applyNodeId(kind, resourceId, ...others),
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

  // The resources that each resource's decide node waits for.
  const decidesAfter = new Map<string, Set<string>>();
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
      decidesAfter.set(resource.id, new Set(dependencies.map(({ id }) => id)));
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

  addCredentialNodes(nodes, opts.credentials ?? [], {
    resourceById,
    decidesAfter,
    lastNode,
    sameUnit: (a, b) => unitOf.get(a) === unitOf.get(b),
  });

  // The nodes that write a record outside its own sequence, one at a time.
  const writersOf = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (!["del-for", "obtain", "refresh"].includes(node.kind)) continue;
    writersOf.set(node.resourceId, [
      ...(writersOf.get(node.resourceId) ?? []),
      node.id,
    ]);
  }
  chain(
    nodes,
    [...writersOf.values()].map((ids) => ids.map((id) => [id, id])),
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
 * Adds the `obtain` and `refresh` nodes of each producer, and chains its
 * consumers. See `buildApplyGraph`.
 */
function addCredentialNodes(
  nodes: Map<string, ApplyGraphNode>,
  credentials: CredentialConsumers[],
  {
    resourceById,
    decidesAfter,
    lastNode,
    sameUnit,
  }: {
    resourceById: Map<string, BaseResource>;
    decidesAfter: Map<string, Set<string>>;
    lastNode: (resource: BaseResource) => string;
    sameUnit: (a: BaseResource, b: BaseResource) => boolean;
  },
): void {
  const add = (node: Omit<ApplyGraphNode, "id">) => {
    const id = applyNodeId(
      node.kind,
      node.resourceId,
      ...(node.producer === undefined ? [] : [node.producer]),
      node.consumer!,
    );
    nodes.set(id, { id, ...node });
  };
  const after = (id: string, kind: ApplyEdgeKind) => ({ id, kind });
  const waitFor = (id: string, edge: ApplyGraphNode["after"][number]) => {
    const node = nodes.get(id)!;
    if (!node.after.some((other) => other.id === edge.id)) {
      node.after.push(edge);
    }
  };
  // One order for every producer, so that the chains of a consumer of two
  // producers agree.
  const rank = new Map(
    (topologicalOrder(nodes) ?? []).map((id, index) => [id, index]),
  );
  // The nodes that act on each resource's decision.
  const actsOn = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const decided =
      node.kind === "del-for"
        ? node.replaced!
        : node.kind === "replace-delete" || node.kind === "apply"
          ? node.resourceId
          : undefined;
    if (decided) actsOn.set(decided, [...(actsOn.get(decided) ?? []), node.id]);
  }

  for (const { producer, consumers, rotates } of credentials) {
    if (!resourceById.has(producer)) continue;
    const ordered = [...new Set(consumers)]
      .filter((id) => id !== producer && resourceById.has(id))
      .sort(
        (a, b) =>
          rank.get(applyNodeId("decide", a))! -
          rank.get(applyNodeId("decide", b))!,
      );
    const last = (id: string) => lastNode(resourceById.get(id)!);
    // Whether the last node of an earlier consumer waits for `later`, a node
    // of a later consumer. Only a placeholder's full node can, as it waits
    // for the other members of its cycle: the chains of every producer
    // follow one order.
    const lastWaitsFor = (id: string, later: string) =>
      last(id) !== applyNodeId("apply", id) && waitsFor(nodes, last(id), later);
    // The last node of an earlier consumer that a later consumer's decide
    // can wait for: its first node, if its full node waits for the later
    // consumer.
    const linkOf = (id: string, decide: string) =>
      lastWaitsFor(id, decide) ? applyNodeId("apply", id) : last(id);
    // The consumers that a rotation in a later `obtain` node refreshes.
    const refreshed: string[] = [];
    // The last refresh node of each consumer so far. A consumer's refresh
    // nodes run in the order of their `obtain` nodes, so that none takes
    // the record back to an older version. The `obtain` nodes that its own
    // nodes wait for come before those that they do not, and only the last
    // of them keeps a refresh node, which is declared at once, so that it
    // runs as early as the other nodes that are ready with it.
    const latest = new Map<string, string>();
    const addRefresh = (id: string, consumer: string, taken: boolean) => {
      let previous = latest.get(id);
      if (taken && previous) {
        nodes.delete(previous);
        previous = undefined;
      }
      add({
        kind: "refresh",
        resourceId: id,
        producer,
        consumer,
        ...(taken ? { taken } : {}),
        after: [
          after(last(id), "sequence"),
          after(applyNodeId("obtain", producer, consumer), "sequence"),
          ...(previous ? [after(previous, "ordering")] : []),
        ],
      });
      latest.set(id, applyNodeId("refresh", id, producer, consumer));
    };
    ordered.forEach((consumer, index) => {
      const decide = applyNodeId("decide", consumer);
      const earlier = ordered.slice(0, index);
      if (index > 0) {
        waitFor(decide, after(linkOf(earlier.at(-1)!, decide), "ordering"));
      }
      if (rotates) refreshed.push(consumer);
      if (!decidesAfter.get(consumer)!.has(producer)) return;
      const obtain = applyNodeId("obtain", producer, consumer);
      add({
        kind: "obtain",
        resourceId: producer,
        consumer,
        after: [
          after(decide, "sequence"),
          ...earlier.map((id) => after(linkOf(id, decide), "ordering")),
        ],
      });
      for (const id of actsOn.get(consumer) ?? []) {
        waitFor(id, after(obtain, "sequence"));
      }
      for (const id of refreshed) {
        addRefresh(id, consumer, id === consumer || lastWaitsFor(id, obtain));
      }
    });
  }

  // A consumer refreshes after the resources it depends on that are
  // refreshed after the same `obtain` node, so that it reads their outputs
  // as they are after their refresh. Members of a cycle depend on each
  // other, so the members of one are refreshed in any order.
  for (const node of nodes.values()) {
    if (node.kind !== "refresh") continue;
    const resource = resourceById.get(node.resourceId)!;
    for (const dependency of resource.getDependencies()) {
      if (sameUnit(resource, dependency)) continue;
      const earlier = applyNodeId(
        "refresh",
        dependency.id,
        node.producer!,
        node.consumer!,
      );
      if (nodes.has(earlier)) waitFor(node.id, after(earlier, "ordering"));
    }
  }
}

/** Whether node `id` waits for node `other`, directly or through others. */
function waitsFor(
  nodes: Map<string, ApplyGraphNode>,
  id: string,
  other: string,
): boolean {
  const seen = new Set<string>();
  const pending = [id];
  while (pending.length > 0) {
    for (const { id: earlier } of nodes.get(pending.pop()!)?.after ?? []) {
      if (earlier === other) return true;
      if (seen.has(earlier)) continue;
      seen.add(earlier);
      pending.push(earlier);
    }
  }
  return false;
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
