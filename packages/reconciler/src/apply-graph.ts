/**
 * The apply graph: the nodes in which deploy creates, updates and replaces
 * the resources in code, and the edges between them. It is built before any
 * node runs, from code and from the state records at the start of the
 * deploy, so that each delivery of a deploy builds the same graph.
 */
import type { BaseResource } from "@notation/resource";
import type { StateNode } from "@notation/state";
import {
  ResourceCycleError,
  isCycle,
  listIds,
  remainingDependencies,
  type DeployUnit,
} from "./cycles";
import { createBlocksDelete } from "./delete-cascade";
import { collectDependents } from "./dependency-graph";
import { getDependencyIds, recordedEdges, retiredEdges } from "./plan";
import {
  instanceExperiment,
  instanceGraph,
  type InstanceGraph,
  type RecordedInstance,
} from "./instances";
import { replaceOrder } from "./physical-names";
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
 * - `full-decide`: decides again for a placeholder, with its full params,
 *   once the other members of its cycle are applied. It decides only an
 *   update.
 * - `full`: updates a placeholder with its full params, as `full-decide`
 *   decided.
 * - `del-for`: deletes a record that blocks the delete of `replaced`, if the
 *   `decide` of `replaced` chose a delete-first replace. With
 *   `retiredOnly`, deletes only the record's retired instances.
 * - `obtain`: gets the value of each credential of the resource that the
 *   operation of `consumer` receives and that deploy does not hold, after
 *   the `decide` of `consumer`, or its `full-decide` with `full`. It
 *   rotates the credential, which writes the resource's record, or loads
 *   the value of a source.
 * - `refresh`: runs after the `obtain` nodes of the turn of `consumer`, in
 *   its `full-decide` phase when `full` is set. It updates the resource
 *   when its record has an older version of a credential than the one that
 *   those `obtain` nodes left, with the new versions of all of them in the
 *   same update.
 */
export type ApplyNodeKind =
  | "decide"
  | "replace-delete"
  | "apply"
  | "full-decide"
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
   * For `del-for` with `retiredOnly`: the generation of the instance that
   * the node deletes, as the record listed it when the graph was built, and
   * its key. Without it, the node deletes every retired instance.
   */
  instance?: { generation: number | "current"; key?: string };
  /**
   * For `obtain`: the consumer whose operation receives the credentials.
   * For `refresh`: the consumer whose turn's `obtain` nodes it follows.
   */
  consumer?: string;
  /**
   * For `obtain`: the node acts on the `full-decide` of `consumer`, a
   * placeholder. For `refresh`: it follows the `obtain` nodes of such a
   * turn.
   */
  full?: boolean;
  /**
   * For `refresh`: the turn it follows is the resource's own last turn, so
   * the resource took the versions that the turn's `obtain` nodes left. The
   * node reads the record even when they rotated nothing, for an operation
   * that a redelivery took from the journal with an older version.
   */
  taken?: boolean;
  /**
   * For `refresh`: the `obtain` nodes of the turn it follows. The chain of
   * the resource's record can make it wait for other `obtain` nodes too.
   */
  obtains?: string[];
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
   * The resources whose cascade has no order, each with its error. The
   * graph leaves their cascades out. Deploy fails such a resource only if
   * its decide node chooses a delete-first replace, and plan refuses only
   * if it plans one.
   */
  unorderable: Map<string, ResourceCycleError>;
};

/**
 * The ID of a node, unique within a graph: its kind, its resource, and the
 * fields that tell apart the nodes of that kind for the resource.
 */
export function applyNodeId(
  kind: ApplyNodeKind,
  resourceId: string,
  {
    replaced,
    consumer,
    full,
    instance,
  }: Pick<
    ApplyGraphNode,
    "replaced" | "consumer" | "full" | "instance"
  > = {},
): string {
  const others = [replaced, consumer].filter(
    (id): id is string => id !== undefined,
  );
  return [
    kind,
    ...[resourceId, ...others].map(encodeURIComponent),
    ...(full ? ["full"] : []),
    ...(typeof instance?.generation === "number"
      ? [`retired-${instance.generation}`]
      : []),
  ].join(":");
}

/**
 * Builds the apply graph. For each resource X in code:
 *
 * - `X:decide` waits for the node after which each code dependency of X has
 *   its output: a placeholder's `full` node, or its `apply` node for a
 *   member of its cycle. A placeholder's `decide` waits only for the
 *   dependencies that its params without contributions keep.
 * - `X:replace-delete` and `X:apply` follow. For a placeholder,
 *   `X:full-decide` follows `X:apply` and the `apply` of every other member
 *   of its cycle, and `X:full` follows `X:full-decide`.
 *
 * Let Y be a resource that has a record. A record D blocks the delete of Y
 * when D's edges in state, or the edges of D's retired instances, point at
 * Y, directly or through other records that block the delete of Y. For each
 * such D there is a node `D:del-for-Y`. It comes after `Y:decide`, and after
 * the node `E:del-for-Y` of each record E that blocks the delete of D.
 * `Y:replace-delete` comes after it.
 *
 * When D is applied before `Y:decide`, D has its edges in code by then. So
 * `D:del-for-Y` deletes only D's retired instances, after `D:apply`, and
 * only the edges in state of other records can block that delete. If D is
 * a placeholder, the node also comes before `D:full-decide`, unless it
 * already follows `D:full`, because both phases write D's record. When D is
 * not applied before `Y:decide`, `D:decide` comes after the node.
 *
 * Code moves D away from Y when D is in code, blocks the delete of Y by
 * edges in state, directly or through other records, and does not reach Y
 * in code. Deploy handles such a D in one of these ways:
 *
 * - "Apply before": deploy applies D before it deletes Y, which moves D
 *   away from Y. `D:del-for-Y` deletes only D's retired instances, after
 *   `D:apply`, or after `D:full` for a placeholder.
 * - "Delete before": deploy deletes D and creates it again.
 *
 * Neither way alone gives a graph without a loop for every state. Each pair
 * of D and Y is "apply before", unless the fewest pairs that fall back to
 * "delete before" for a graph without a loop include it. The search for
 * them switches only pairs whose `del-for` node is on a loop, and gives up
 * after `FALLBACK_SEARCH_LIMIT` graphs: the loop of the last graph it built
 * whose loop has a pair on it then makes its cascades unorderable, as
 * below.
 *
 * The producers of `credentials` that can rotate, and share a consumer,
 * directly or through other producers, have one chain. Each other producer
 * has a chain of its own. Each consumer C of a chain's producers has a
 * turn in it: from `C:decide` to `C:apply`, if `C:decide` waits for one of
 * them, and for a placeholder, from `C:full-decide` to `C:full`. A turn has
 * an `obtain` node for each producer P of the chain that C takes, and that
 * `C:decide` waits for in the first turn. In a topological order of the
 * graph without these edges, in which a turn goes after every turn whose
 * start its end waits for (see `chainOrder`):
 *
 *     Ci-1:apply ─▶ Ci:decide ─▶ P:obtain@Ci ─▶ Ci:replace-delete, Ci:apply
 *     Ci-1:apply ─▶ Ci:full-decide ─▶ P:obtain@Ci:full ─▶ Ci:full
 *
 * Each turn starts after the last node of the turn before it, as it reads
 * the versions of credentials that an earlier `obtain` node can change.
 * `P:obtain@Ci` also waits for the last node of every earlier turn that has
 * an `obtain` node of P, or of another producer of Ci's turn, so that it
 * knows whether one of those turns failed. After such a failure, no
 * `obtain` node of Ci's turn rotates. A rotation would revoke the value
 * that the failed consumer uses. It could also leave Ci blocked by a
 * sibling `obtain` node that may not rotate, with a value that this node
 * revoked.
 *
 * When no producer of a chain can rotate, its turns are not ordered: its
 * `obtain` nodes only load a source's value or defer the error for a
 * credential that deploy does not hold, so none changes a version that a
 * later turn reads, and none blocks a consumer. Its `obtain` nodes still
 * run one at a time, by the chain of each resource's record writers below.
 *
 * When the producers can rotate, Ci's turn is followed by a refresh node
 * `Ck:refresh@Ci` for each consumer Ck that takes a credential that the
 * turn obtains and has no turn left in the chain. A consumer with a turn
 * left, such as a placeholder whose full node has not run yet, takes the
 * new version in that turn instead. The refresh node waits for every
 * `obtain` node of Ci's turn and for the last node of Ck's last turn so
 * far. So it updates Ck once per turn, with the versions of every
 * credential that the turn obtained, and never with a version that another
 * `obtain` node of the turn revoked. The refresh after a consumer's own
 * last turn checks its record even when nothing rotated. The `obtain`
 * nodes of each turn wait for the refresh nodes after the turn before, so
 * that a rotation never revokes a version that one of them is about to
 * send.
 *
 * The chains can nest one turn inside another in a way that every order of
 * the turns makes a loop. The fallback to "delete before" then removes the
 * loop as any other, so a chain can switch a pair that the graph without
 * the chains applies before.
 *
 * When a placeholder takes a credential of another placeholder of its
 * cycle, the full nodes of the two run one after the other, in the order
 * of the cycle's placeholders, as an `obtain` node of one writes the record
 * that the full nodes of the other read and write.
 *
 * The nodes of each resource other than its decide, replace-delete, apply
 * and full nodes write its record, and are chained: its `del-for`, its
 * `obtain` and its `refresh` nodes. Each chain follows a topological order
 * of the graph as it is before the chain is added.
 *
 * A resource X in code whose current instance lacks a dependency that its
 * code has is held back when that dependency reaches, by edges in code or
 * of current instances in state, a record Y in code whose current instance
 * has a stale edge that blocks X's delete, directly or through the current
 * instances of other records. `X:decide` waits for `Y:apply`, which removes
 * that edge, with a `sequence` edge, unless `Y:apply` already waits for
 * `X:decide`. Updating X first would close, in the cloud, a loop of edges
 * that block deletes, which no later deploy could undo if Y's apply fails.
 *
 * A loop that has no "apply before" pair on it, but goes through the
 * cascade of a replace, makes that cascade unorderable: the graph is built
 * again without it, and `unorderable` holds its `ResourceCycleError`,
 * naming the resources. A failed deploy can leave such a state, for a
 * replace that the next deploy may not decide. Any other loop without such
 * a pair throws the error.
 */
export function buildApplyGraph(opts: ApplyGraphOptions): ApplyGraph {
  const unorderable = new Map<string, ResourceCycleError>();
  for (;;) {
    const { nodes, loop, inTurns, capped } = fallBack(opts, unorderable);
    if (!loop) {
      return {
        nodes: topologicalOrder(nodes).map((id) => nodes.get(id)!),
        unorderable,
      };
    }
    const replaced = unique(
      loop.flatMap((id) => nodes.get(id)!.replaced ?? []),
    );
    if (replaced.length === 0) {
      throw loopError(nodes, loop, { refuses: true, inTurns });
    }
    for (const id of replaced) {
      unorderable.set(id, loopError(nodes, loop, { inTurns, capped }));
    }
  }
}

/**
 * The most graphs that the search for pairs to switch builds before it
 * gives up. Its worst case grows exponentially with the pairs on the
 * loops, and no random state has needed more than a few hundred.
 */
export const FALLBACK_SEARCH_LIMIT = 1000;

/**
 * Finds the fewest pairs to fall back to "delete before" so that the graph
 * has no loop. Returns the first graph without a loop, or else a loop whose
 * cascades `buildApplyGraph` leaves out: a loop with no pair on it, or, if
 * the search builds `capped` graphs, its limit, the loop of the last graph
 * it built that has a pair on its loop.
 * `inTurns` says that the loop goes through the turns of a credential chain.
 */
function fallBack(
  opts: ApplyGraphOptions,
  unorderable: ReadonlyMap<string, unknown>,
): {
  nodes: Map<string, ApplyGraphNode>;
  loop?: string[];
  inTurns?: boolean;
  capped?: number;
} {
  // Breadth first, from the graph with every pair "apply before": each
  // graph's children switch one more pair, for each pair on its loop. So
  // the first graph without a loop has the fewest switched pairs of the
  // graphs that the search reaches. A greedy search that keeps its first
  // switch can reach a loop with no pair where another switch removes it.
  const limit = Math.max(1, opts.fallbackSearchLimit ?? FALLBACK_SEARCH_LIMIT);
  const queue: string[][] = [[]];
  const seen = new Set([""]);
  // The last graph built whose loop has a pair on it.
  let last: ReturnType<typeof constructApplyGraph> | undefined;
  let stuck: ReturnType<typeof constructApplyGraph> | undefined;
  for (const [index, switched] of queue.entries()) {
    // At the limit, the search leaves out the cascades on the loop of the
    // last graph it built whose loop has a pair on it, which therefore goes
    // through a cascade. That graph is one of the deepest, so its switches
    // removed the loops of the graphs before it, and its loop is one that
    // the search had not got past. The first graph's loop can be one that
    // a switch removes, while a loop elsewhere that no switch removes keeps
    // every graph within the limit from having none.
    if (index === limit) return { ...last!, capped: limit };
    const graph = constructApplyGraph(opts, new Set(switched), unorderable);
    if (!graph.loop) return graph;
    const pairs = unique(
      graph.loop.flatMap((id) => graph.applyBefore.get(id) ?? []),
    );
    if (pairs.length === 0) stuck ??= graph;
    else last = graph;
    for (const pair of pairs) {
      const next = [...switched, pair].sort();
      if (seen.has(next.join())) continue;
      seen.add(next.join());
      queue.push(next);
    }
  }
  return stuck!;
}

type ApplyGraphOptions = {
  units: DeployUnit[];
  records: StateNode[];
  registry: ResourceRegistry;
  /** The consumers of the credentials of each producer in code. */
  credentials?: CredentialConsumers[];
  /** Overrides `FALLBACK_SEARCH_LIMIT`, for tests. */
  fallbackSearchLimit?: number;
};

/**
 * The error for a loop in the apply graph that no fallback removes. Apart
 * from `capped`, the random tests find one only in states where a record
 * keeps a retired instance that an earlier deploy did not delete. See
 * "Apply Graph" in `docs/internals/durable-execution.md`.
 *
 * @param refuses Deploy refuses before any change.
 * @param inTurns The loop goes through the turns of a credential chain.
 * @param capped The number of graphs after which the search for pairs to
 *   switch gave up, so the loop may have an order that it did not find.
 */
function loopError(
  nodes: Map<string, ApplyGraphNode>,
  loop: string[],
  {
    refuses = false,
    inTurns = false,
    capped,
  }: { refuses?: boolean; inTurns?: boolean; capped?: number },
): ResourceCycleError {
  const list = (ids: string[]) => listIds(ids.map((id) => ({ id })));
  const ids = unique(loop.map((id) => nodes.get(id)!.resourceId));
  const replaced = unique(loop.flatMap((id) => nodes.get(id)!.replaced ?? []));
  const subject = `Deploy cannot order the changes to ${list(ids)}${replaced.length > 0 ? ` for a delete-first replace of ${list(replaced)}` : ""}: `;
  const cause = inTurns
    ? "they take credentials that deploy can rotate in turns, one at a time, and these turns form a loop with the deletes that their records in state block"
    : `by their records in state${capped === undefined ? ", which include their retired instances," : ","} they block each other's deletes in a loop`;
  if (capped !== undefined) {
    return new ResourceCycleError(
      subject +
        `${cause}, and deploy gave up after it built ${capped} ${capped === 1 ? "graph" : "graphs"} without finding the resources to delete and create again that remove it. ` +
        `Deploy a version of the code that changes fewer of these resources, then deploy this version.`,
    );
  }
  return new ResourceCycleError(
    subject +
      `${cause}.${refuses ? " Nothing was changed." : ""} ` +
      `If a retired instance is left from an earlier deploy, deploy the previous version of the code to delete it, then deploy this version.`,
  );
}

/**
 * Builds the graph of `buildApplyGraph`, with "delete before" for the pairs
 * of a dependent and a replaced resource in `deleteBefore`, and without the
 * cascades of the resources in `unorderable`. Returns the
 * graph, the pair of each `del-for` node that is "apply before", and the
 * nodes of a loop if the graph has one, with `inTurns` if the loop goes
 * through the turns of a credential chain.
 */
function constructApplyGraph(
  opts: ApplyGraphOptions,
  deleteBefore: ReadonlySet<string>,
  unorderable: ReadonlyMap<string, unknown>,
): {
  nodes: Map<string, ApplyGraphNode>;
  applyBefore: Map<string, string>;
  loop?: string[];
  inTurns?: boolean;
} {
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
  const add = addTo(nodes);
  // The node after which `dependency` has the output that `reader` takes.
  const outputNode = (dependency: BaseResource, reader: BaseResource) =>
    isPlaceholder(dependency) && unitOf.get(dependency) !== unitOf.get(reader)
      ? applyNodeId("full", dependency.id)
      : applyNodeId("apply", dependency.id);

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
    const { placeholders } = unit;
    for (const [index, placeholder] of placeholders.entries()) {
      const takes = (consumer: BaseResource, producer: BaseResource) =>
        (opts.credentials ?? []).some(
          (entry) =>
            entry.producer === producer.id &&
            entry.consumers.includes(consumer.id),
        );
      // The placeholders before it whose credentials it takes, or that take
      // its credentials. Its full-decide node waits for their full nodes.
      const earlier = placeholders
        .slice(0, index)
        .filter(
          (other) => takes(placeholder, other) || takes(other, placeholder),
        );
      const decide = add("full-decide", placeholder.id, [
        after(applyNodeId("apply", placeholder.id), "sequence"),
        ...unit.members
          .filter((member) => member !== placeholder)
          .map((member) =>
            after(applyNodeId("apply", member.id), "dependency"),
          ),
        ...earlier.map((other) =>
          after(applyNodeId("full", other.id), "ordering"),
        ),
      ]);
      add("full", placeholder.id, [after(decide.id, "sequence")]);
    }
  }

  const recordById = new Map(records.map((node) => [node.id, node]));
  const blocksDelete = createBlocksDelete(records, registry);
  // The edges of each record's current instance, and those with the edges
  // of its retired instances.
  const currentEdges = new Map(
    records.map((node) => [node.id, recordedEdges(node, resourceById)]),
  );
  const stateEdges = new Map(
    records.map((node) => [
      node.id,
      [...currentEdges.get(node.id)!, ...retiredEdges(node)],
    ]),
  );
  const reachesInCode = reachability(resources);
  // The pair of each `del-for` node that is "apply before".
  const applyBefore = new Map<string, string>();
  // Only a resource with a record has an instance to delete, and only a
  // record can block that delete. So a resource without a record has no
  // cascade, and each member of a cascade is a record.
  // The rule of `evidence/placeholder-cascade.md`: the apply node of a
  // placeholder with a stale blocking edge keeps that edge.
  const keepsStaleEdge = (id: string) => {
    const inCode = getDependencyIds(resourceById.get(id)!);
    return (currentEdges.get(id) ?? []).some(
      (dependency) =>
        !inCode.includes(dependency) && blocksDelete(id, dependency),
    );
  };
  const instances = instanceGraph(records, registry, resourceById);
  for (const replaced of resources) {
    if (!recordById.has(replaced.id) || unorderable.has(replaced.id)) {
      continue;
    }
    // A create-first replace never runs its cascade.
    if (
      instanceExperiment.skipCreateFirst &&
      replaceOrder(replaced) === "create-first"
    ) {
      continue;
    }
    const applied = new Set(
      [
        ...reached(applyNodeId("decide", replaced.id), earlierOf(nodes)),
      ].flatMap((id) => {
        const node = nodes.get(id);
        return node &&
          (node.kind === "full" ||
            (node.kind === "apply" &&
              !(
                instanceExperiment.placeholderRule &&
                isPlaceholder(resourceById.get(node.resourceId)!) &&
                keepsStaleEdge(node.resourceId)
              )))
          ? [node.resourceId]
          : [];
      }),
    );
    if (instanceExperiment.edges !== "record") {
      addInstanceCascade(nodes, replaced.id, {
        instances,
        applied,
        applyBefore,
        deleteBefore,
        inCode: (id) => resourceById.has(id),
        reachesInCode: (id) => reachesInCode.get(id)!.has(replaced.id),
        isPlaceholder: (id) => isPlaceholder(resourceById.get(id)!),
      });
      continue;
    }
    // The records in code that the cascade of Y reaches, by edges in state,
    // and that code does not reach Y from. Deploy applies them before it
    // deletes Y, which moves them away from Y ("apply before"), unless
    // their pair fell back to "delete before". A record whose code reaches
    // Y is applied after Y, so it can only be deleted before.
    const movedAway = new Set(
      collectDependents(
        replaced.id,
        stateEdges,
        (dependent, dependency) =>
          stateEdges.get(dependent)!.includes(dependency) &&
          blocksDelete(dependent, dependency),
      ).filter(
        (id) =>
          resourceById.has(id) &&
          !applied.has(id) &&
          !reachesInCode.get(id)!.has(replaced.id) &&
          !deleteBefore.has(pairKey(id, replaced.id)),
      ),
    );
    for (const id of movedAway) applied.add(id);
    const edgesAt = (id: string): string[] => {
      const edges = stateEdges.get(id) ?? [];
      const resource = resourceById.get(id);
      // A record applied before the decision has its edges in code, and
      // its old edges can remain on a retired instance.
      return applied.has(id) && resource
        ? [...edges, ...getDependencyIds(resource)]
        : edges;
    };
    const edgesById = new Map(records.map(({ id }) => [id, edgesAt(id)]));
    // Only the retired instances of a record applied before the delete are
    // deleted, and a record in code points at the live instance once it is
    // applied. So only edges in state can block that delete.
    const blocks = (dependent: string, dependency: string) =>
      (applied.has(dependency) ? stateEdges : edgesById)
        .get(dependent)!
        .includes(dependency) && blocksDelete(dependent, dependency);

    const found = new Set(collectDependents(replaced.id, edgesById, blocks));
    const cascade = records
      .filter(({ id }) => found.has(id))
      .map(({ id }) => ({
        id,
        retiredOnly: applied.has(id) && resourceById.has(id),
      }));
    if (cascade.length === 0) continue;

    const decide = applyNodeId("decide", replaced.id);
    const replaceDelete = applyNodeId("replace-delete", replaced.id);
    for (const { id, retiredOnly } of cascade) {
      const node = add(
        "del-for",
        id,
        [
          after(decide, "sequence"),
          ...cascade
            .filter((other) => other.id !== id && blocks(other.id, id))
            .map((other) =>
              after(
                applyNodeId("del-for", other.id, { replaced: replaced.id }),
                "sequence",
              ),
            ),
          ...(retiredOnly
            ? [
                after(
                  applyNodeId(
                    movedAway.has(id) && isPlaceholder(resourceById.get(id)!)
                      ? "full"
                      : "apply",
                    id,
                  ),
                  "sequence",
                ),
              ]
            : []),
        ],
        { replaced: replaced.id, ...(retiredOnly ? { retiredOnly } : {}) },
      );
      waitFor(nodes, replaceDelete, after(node.id, "sequence"));
      if (movedAway.has(id)) applyBefore.set(node.id, pairKey(id, replaced.id));
      const resource = resourceById.get(id);
      if (retiredOnly || !resource) continue;
      waitFor(nodes, applyNodeId("decide", id), after(node.id, "ordering"));
      if (isPlaceholder(resource)) {
        waitFor(
          nodes,
          applyNodeId("full-decide", id),
          after(node.id, "ordering"),
        );
      }
    }
  }

  // A placeholder's full-decide node reads its record and its full node
  // writes it, so a `del-for` node that deletes the placeholder's retired
  // instances after its apply node runs before that second phase, unless
  // it already waits for it. Otherwise the full node's write fails with a
  // version conflict.
  for (const node of nodes.values()) {
    if (node.kind !== "del-for" || !node.retiredOnly) continue;
    const resource = resourceById.get(node.resourceId);
    if (!resource || !isPlaceholder(resource)) continue;
    const full = applyNodeId("full", node.resourceId);
    if (reached(node.id, earlierOf(nodes)).has(full)) {
      continue;
    }
    waitFor(
      nodes,
      applyNodeId("full-decide", node.resourceId),
      after(node.id, "ordering"),
    );
  }

  // Whether `dependent` is in code and its current instance has a stale
  // edge to `dependency` that blocks its delete: code no longer reaches it.
  const staleBlockingEdge = (dependent: string, dependency: string) =>
    resourceById.has(dependent) &&
    currentEdges.get(dependent)!.includes(dependency) &&
    blocksDelete(dependent, dependency) &&
    !reachesInCode.get(dependent)!.has(dependency);
  holdBackNewEdges(nodes, resources, currentEdges, (id) => {
    const blocking = [
      id,
      ...collectDependents(
        id,
        currentEdges,
        (dependent, dependency) =>
          currentEdges.get(dependent)!.includes(dependency) &&
          blocksDelete(dependent, dependency),
      ),
    ];
    return new Set(
      [...currentEdges.keys()].filter(
        (other) =>
          other !== id &&
          blocking.some((blocked) => staleBlockingEdge(other, blocked)),
      ),
    );
  });

  // The credential chains and the record chains follow a topological order,
  // which exists only for a graph without a loop.
  const cascadeLoop = findLoop(nodes);
  if (cascadeLoop) return { nodes, applyBefore, loop: cascadeLoop };

  addCredentialNodes(nodes, opts.credentials ?? [], {
    resourceById,
    decidesAfter,
    isPlaceholder,
    sameUnit: (a, b) => unitOf.get(a) === unitOf.get(b),
  });

  // A chain can nest one turn inside another, which makes a loop with an
  // "apply before" pair on it. The record chains would follow no order then,
  // and could close a loop through their own edges that hides that pair.
  const credentialLoop = findLoop(nodes);
  if (credentialLoop) {
    return { nodes, applyBefore, loop: credentialLoop, inTurns: true };
  }

  // Chains the nodes that write a resource's record outside its decide,
  // replace-delete, apply and full nodes, so that they write it one at a
  // time.
  const writersOf = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (!["del-for", "obtain", "refresh"].includes(node.kind)) continue;
    writersOf.set(node.resourceId, [
      ...(writersOf.get(node.resourceId) ?? []),
      node.id,
    ]);
  }
  chain(nodes, [...writersOf.values()]);
  const loop = findLoop(nodes);
  return { nodes, applyBefore, ...(loop ? { loop, inTurns: true } : {}) };
}

/**
 * Adds the cascade of a delete-first replace of Y over the instances that
 * state records. It starts from the instances of Y and follows the
 * instances that block the delete of the next. For each instance it
 * reaches, of a record D:
 *
 * - A retired instance is deleted by a node of its own. The node writes D's
 *   record, so it runs before `D:decide`, or after `D:apply` when D is
 *   applied before Y decides or its pair fell back to that.
 * - The current instance of a D that is applied before Y's delete, or that
 *   code moves away from Y, is left to `D:apply`. If that replaces it
 *   create-first, the node after it deletes it as a retired instance.
 * - The current instance of any other D is deleted with the record, after
 *   the record's retired instances, which the cascade then also reaches.
 *
 * Each node comes after the nodes of the instances that block the delete of
 * its own.
 */
function addInstanceCascade(
  nodes: Map<string, ApplyGraphNode>,
  replaced: string,
  {
    instances,
    applied,
    applyBefore,
    deleteBefore,
    inCode,
    reachesInCode,
    isPlaceholder,
  }: {
    instances: InstanceGraph;
    applied: ReadonlySet<string>;
    applyBefore: Map<string, string>;
    deleteBefore: ReadonlySet<string>;
    inCode: (id: string) => boolean;
    /** Whether code reaches Y from a resource. */
    reachesInCode: (id: string) => boolean;
    isPlaceholder: (id: string) => boolean;
  },
): void {
  const movedAway = (id: string) =>
    inCode(id) &&
    !applied.has(id) &&
    !reachesInCode(id) &&
    !deleteBefore.has(pairKey(id, replaced));
  /** Whether the node of D's current instance deletes the record. */
  const deletesRecord = (id: string) => !applied.has(id) && !movedAway(id);

  const found = new Set<RecordedInstance>();
  const pending = [...instances.byRecord.get(replaced)!];
  const reach = (instance: RecordedInstance) => {
    if (instance.recordId === replaced || found.has(instance)) return;
    found.add(instance);
    pending.push(instance);
  };
  while (pending.length > 0) {
    const used = pending.pop()!;
    for (const user of instances.all) {
      if (instances.blocks(user, used)) reach(user);
    }
    if (
      used.recordId !== replaced &&
      used.generation === "current" &&
      deletesRecord(used.recordId)
    ) {
      for (const other of instances.byRecord.get(used.recordId)!) reach(other);
    }
  }
  if (found.size === 0) return;

  const add = addTo(nodes);
  const decide = applyNodeId("decide", replaced);
  const nodeOf = (instance: RecordedInstance) =>
    applyNodeId("del-for", instance.recordId, {
      replaced,
      instance: instance.generation === "current" ? undefined : instance,
    });
  // In the order of the records, so that the graph does not depend on the
  // order of the search.
  for (const instance of instances.all) {
    if (!found.has(instance)) continue;
    const { recordId: id, generation, key } = instance;
    const current = generation === "current";
    const whole = current && deletesRecord(id);
    const node = add(
      "del-for",
      id,
      [
        after(decide, "sequence"),
        ...[...found]
          .filter(
            (other) =>
              instances.blocks(other, instance) ||
              (whole && other !== instance && other.recordId === id),
          )
          .map((other) => after(nodeOf(other), "sequence")),
      ],
      {
        replaced,
        ...(whole
          ? {}
          : {
              retiredOnly: true,
              instance: { generation, ...(key ? { key } : {}) },
            }),
      },
    );
    waitFor(
      nodes,
      applyNodeId("replace-delete", replaced),
      after(node.id, "sequence"),
    );
    if (!inCode(id)) continue;
    const beforeDecide = () => {
      waitFor(nodes, applyNodeId("decide", id), after(node.id, "ordering"));
      if (isPlaceholder(id)) {
        waitFor(
          nodes,
          applyNodeId("full-decide", id),
          after(node.id, "ordering"),
        );
      }
    };
    if (current) {
      if (whole) {
        beforeDecide();
        continue;
      }
      const moved = movedAway(id);
      const applies = moved && isPlaceholder(id) ? "full" : "apply";
      waitFor(nodes, node.id, after(applyNodeId(applies, id), "sequence"));
      if (moved) applyBefore.set(node.id, pairKey(id, replaced));
      continue;
    }
    const retiredPair = JSON.stringify(["retired", id, replaced]);
    if (applied.has(id) || deleteBefore.has(retiredPair)) {
      // The instance is retired whatever D's apply does, so a failure of
      // that does not stop its delete.
      waitFor(nodes, node.id, after(applyNodeId("apply", id), "ordering"));
    } else {
      beforeDecide();
      applyBefore.set(node.id, retiredPair);
    }
  }
}

const after = (id: string, kind: ApplyEdgeKind) => ({ id, kind });

/**
 * Makes the decide node of each resource X that takes a new dependency wait
 * for the apply node of each record Y that the dependency reaches, by edges
 * in code or of current instances in state, when Y's current instance has a
 * stale edge that blocks X's delete, directly or through the current
 * instances of other records. See `buildApplyGraph`.
 *
 * A Y that blocks X's delete only through a record Z needs the wait as much
 * as one with an edge to X. If Z keeps its edge to X in code, nothing else
 * holds X back, and the loop that X's update closes goes through Y's stale
 * edge to Z, which only `Y:apply` removes. "Moves away" follows the same
 * edges, for the same reason, but through retired instances too.
 *
 * Only current instances count: a retired instance is not updated, so X's
 * dependency is new if X's current instance lacks it, and `Y:apply` does
 * not remove an edge of Y's retired instance.
 *
 * @param staleBlockers The records Y of a resource X.
 */
function holdBackNewEdges(
  nodes: Map<string, ApplyGraphNode>,
  resources: BaseResource[],
  currentEdges: ReadonlyMap<string, readonly string[]>,
  staleBlockers: (id: string) => ReadonlySet<string>,
): void {
  const edges = new Map(currentEdges);
  for (const resource of resources) {
    edges.set(resource.id, [
      ...getDependencyIds(resource),
      ...(currentEdges.get(resource.id) ?? []),
    ]);
  }
  const reachedFrom = (id: string) =>
    reached(id, (other) => edges.get(other) ?? []).add(id);
  for (const resource of resources) {
    const recorded = currentEdges.get(resource.id);
    if (!recorded) continue;
    const added = getDependencyIds(resource).filter(
      (id) => !recorded.includes(id),
    );
    if (added.length === 0) continue;
    const reachable = new Set(added.flatMap((id) => [...reachedFrom(id)]));
    const decide = applyNodeId("decide", resource.id);
    const blockers = staleBlockers(resource.id);
    for (const id of currentEdges.keys()) {
      if (!reachable.has(id) || !blockers.has(id)) continue;
      const apply = applyNodeId("apply", id);
      // X already waits for Y if Y is a dependency of X in code.
      if (
        reached(apply, earlierOf(nodes)).has(decide) ||
        nodes
          .get(decide)!
          .after.some((edge) => edge.id === apply && edge.kind !== "ordering")
      ) {
        continue;
      }
      // Y is not a dependency of X, so X is not created again against Y's
      // record if Y fails: it does not act.
      waitFor(nodes, decide, after(apply, "sequence"));
    }
  }
}

const pairKey = (dependent: string, replaced: string) =>
  JSON.stringify([dependent, replaced]);

/**
 * The IDs of the resources that each resource reaches through its
 * dependencies in code, by its ID.
 */
function reachability(resources: BaseResource[]): Map<string, Set<string>> {
  const declared = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  const reached = new Map<string, Set<string>>();
  for (const resource of resources) {
    const seen = new Set<string>();
    const pending = [resource];
    while (pending.length > 0) {
      for (const { id } of pending.pop()!.getDependencies()) {
        const dependency = declared.get(id);
        if (!dependency || seen.has(id)) continue;
        seen.add(id);
        pending.push(dependency);
      }
    }
    reached.set(resource.id, seen);
  }
  return reached;
}

/** The IDs of the nodes of a loop, in the order of its edges, if any. */
function findLoop(nodes: Map<string, ApplyGraphNode>): string[] | undefined {
  // 1 while a node is on the path of the search, 2 once it is done.
  const state = new Map<string, 1 | 2>();
  for (const start of nodes.keys()) {
    if (state.has(start)) continue;
    // Without recursion, as a graph can be deep. Each entry is a node and
    // the index of the next edge to follow from it.
    const path: [string, number][] = [[start, 0]];
    state.set(start, 1);
    while (path.length > 0) {
      const top = path.at(-1)!;
      const edges = nodes.get(top[0])!.after;
      if (top[1] === edges.length) {
        state.set(top[0], 2);
        path.pop();
        continue;
      }
      const next = edges[top[1]++]!.id;
      if (state.get(next) === 1) {
        const ids = path.map(([id]) => id);
        return ids.slice(ids.indexOf(next));
      }
      if (!state.has(next)) {
        state.set(next, 1);
        path.push([next, 0]);
      }
    }
  }
  return undefined;
}

/**
 * Returns a function that adds a node to `nodes`, with the ID that
 * `applyNodeId` gives its fields.
 */
function addTo(nodes: Map<string, ApplyGraphNode>) {
  return (
    kind: ApplyNodeKind,
    resourceId: string,
    edges: ApplyGraphNode["after"],
    fields: Omit<Partial<ApplyGraphNode>, "id" | "kind" | "resourceId"> = {},
  ): ApplyGraphNode => {
    const node: ApplyGraphNode = {
      id: applyNodeId(kind, resourceId, fields),
      kind,
      resourceId,
      ...fields,
      after: [],
    };
    nodes.set(node.id, node);
    for (const edge of edges) waitFor(nodes, node.id, edge);
    return node;
  };
}

/**
 * Makes node `id` wait for `edge`. When the node already waits for the
 * edge's node, a `dependency` or `sequence` edge replaces an `ordering` one,
 * so that the edges are the same in whichever order they are added.
 */
function waitFor(
  nodes: Map<string, ApplyGraphNode>,
  id: string,
  edge: ApplyGraphNode["after"][number],
): void {
  const node = nodes.get(id)!;
  const existing = node.after.find((other) => other.id === edge.id);
  if (!existing) {
    node.after.push(edge);
  } else if (existing.kind === "ordering") {
    existing.kind = edge.kind;
  } else if (edge.kind !== "ordering" && edge.kind !== existing.kind) {
    // Nodes read `dependency` and `sequence` edges differently, so neither
    // is stronger than the other.
    throw new Error(
      `${id} would wait for ${edge.id} with both a ${existing.kind} and a ${edge.kind} edge.`,
    );
  }
}

/**
 * Adds the `obtain` and `refresh` nodes of the producers, and chains the
 * turns of their consumers. See `buildApplyGraph`.
 */
function addCredentialNodes(
  nodes: Map<string, ApplyGraphNode>,
  credentials: CredentialConsumers[],
  {
    resourceById,
    decidesAfter,
    isPlaceholder,
    sameUnit,
  }: {
    resourceById: Map<string, BaseResource>;
    decidesAfter: Map<string, Set<string>>;
    isPlaceholder: (resource: BaseResource) => boolean;
    sameUnit: (a: BaseResource, b: BaseResource) => boolean;
  },
): void {
  const add = addTo(nodes);
  // The nodes that act on each decide node's decision.
  const actsOn = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const decide =
      node.kind === "del-for"
        ? applyNodeId("decide", node.replaced!)
        : node.kind === "replace-delete" || node.kind === "apply"
          ? applyNodeId("decide", node.resourceId)
          : node.kind === "full"
            ? applyNodeId("full-decide", node.resourceId)
            : undefined;
    if (decide) actsOn.set(decide, [...(actsOn.get(decide) ?? []), node.id]);
  }

  for (const group of chainGroups(credentials, resourceById)) {
    // The turns of a group are ordered by a topological order, which a loop
    // made by an earlier group leaves without some of its nodes.
    if (findLoop(nodes)) return;
    // The producers of the group whose credentials each consumer takes.
    const producersOf = new Map<string, string[]>();
    for (const { producer, consumers } of group) {
      for (const consumer of consumers) {
        if (consumer === producer || !resourceById.has(consumer)) continue;
        const producers = producersOf.get(consumer) ?? [];
        if (!producers.includes(producer)) producers.push(producer);
        producersOf.set(consumer, producers);
      }
    }
    const takes = (consumer: string, producers: string[]) =>
      producers.some((id) => producersOf.get(consumer)?.includes(id));
    // The turns of the consumers: the decide node that starts each, the
    // node that ends it, and the producers that obtain in it.
    const consumerTurns = [...producersOf].flatMap(([consumer, producers]) => {
      const turns: {
        consumer: string;
        full: boolean;
        producers: string[];
        start: string;
        end: string;
      }[] = [];
      // A placeholder that takes a credential only through the
      // contributions that its first node leaves out has no first turn
      // for it.
      const first = producers.filter((id) =>
        decidesAfter.get(consumer)!.has(id),
      );
      if (first.length > 0) {
        turns.push({
          consumer,
          full: false,
          producers: first,
          start: applyNodeId("decide", consumer),
          end: applyNodeId("apply", consumer),
        });
      }
      if (isPlaceholder(resourceById.get(consumer)!)) {
        turns.push({
          consumer,
          full: true,
          producers,
          start: applyNodeId("full-decide", consumer),
          end: applyNodeId("full", consumer),
        });
      }
      return turns;
    });
    const turns = chainOrder(nodes, consumerTurns);
    const rotates = group.some((entry) => entry.rotates);
    // The end node of each consumer whose last turn in the chain has been
    // added. Such a consumer is refreshed after each later turn that
    // obtains a credential it takes.
    const ended = new Map<string, string>();
    // The last refresh node of each consumer so far, after which its next
    // one runs, so that none takes the record back to an older version.
    const latest = new Map<string, string>();
    // The refresh nodes after the turn before, which the `obtain` nodes of
    // the next turn wait for, so that no rotation revokes a version that
    // one of them is about to send.
    let refreshes: string[] = [];
    turns.forEach((turn, index) => {
      const { consumer, full, producers, start, end } = turn;
      // Without a rotation, a turn waits for no earlier turn. See
      // `buildApplyGraph`.
      const earlier = rotates ? turns.slice(0, index) : [];
      if (earlier.length > 0) {
        waitFor(nodes, start, after(earlier.at(-1)!.end, "ordering"));
      }
      const obtains = producers.map(
        (producer) =>
          add(
            "obtain",
            producer,
            [
              after(start, "sequence"),
              // The earlier turns with an `obtain` node of any producer of
              // this turn, not only of `producer`. A sibling `obtain` node
              // that may not rotate leaves the consumer blocked, so this
              // node must not rotate either.
              ...earlier
                .filter((other) =>
                  other.producers.some((id) => producers.includes(id)),
                )
                .map((other) => after(other.end, "ordering")),
              ...refreshes.map((id) => after(id, "ordering")),
            ],
            { consumer, ...(full ? { full } : {}) },
          ).id,
      );
      for (const id of actsOn.get(start) ?? []) {
        for (const obtain of obtains) {
          waitFor(nodes, id, after(obtain, "sequence"));
        }
      }
      const last = !turns
        .slice(index + 1)
        .some((other) => other.consumer === consumer);
      if (last) ended.set(consumer, end);
      if (!rotates) return;
      refreshes = [];
      for (const [id, lastEnd] of ended) {
        if (!takes(id, producers)) continue;
        const previous = latest.get(id);
        const refresh = add(
          "refresh",
          id,
          [
            after(lastEnd, "sequence"),
            ...obtains.map((obtain) => after(obtain, "sequence")),
            ...(previous ? [after(previous, "ordering")] : []),
          ],
          {
            consumer,
            ...(full ? { full } : {}),
            ...(id === consumer ? { taken: true } : {}),
            obtains,
          },
        ).id;
        latest.set(id, refresh);
        refreshes.push(refresh);
      }
    });
  }

  // A consumer refreshes after the resources it depends on that are
  // refreshed after the same turn, so that it reads their outputs as they
  // are after their refresh. Members of a cycle depend on each other, so
  // the members of one are refreshed in any order.
  for (const node of nodes.values()) {
    if (node.kind !== "refresh") continue;
    const resource = resourceById.get(node.resourceId)!;
    for (const dependency of resource.getDependencies()) {
      if (sameUnit(resource, dependency)) continue;
      const earlier = applyNodeId("refresh", dependency.id, node);
      if (nodes.has(earlier)) {
        waitFor(nodes, node.id, after(earlier, "ordering"));
      }
    }
  }
}

/**
 * Groups the producers in code whose consumers take turns in one chain.
 * Producers that can rotate and share a consumer are in one group, through
 * any number of shared consumers, because the turn of a consumer of two of
 * them can rotate both, and an earlier consumer of both must then be
 * refreshed with both new versions at once. Each other producer is a group
 * of its own.
 */
function chainGroups(
  credentials: CredentialConsumers[],
  resourceById: Map<string, BaseResource>,
): CredentialConsumers[][] {
  const groups: CredentialConsumers[][] = [];
  // The group of each consumer of a producer that can rotate.
  const groupOf = new Map<string, CredentialConsumers[]>();
  for (const entry of credentials) {
    if (!resourceById.has(entry.producer)) continue;
    if (!entry.rotates) {
      groups.push([entry]);
      continue;
    }
    const consumers = entry.consumers.filter(
      (id) => id !== entry.producer && resourceById.has(id),
    );
    const joined = unique(
      consumers.flatMap((id) => {
        const group = groupOf.get(id);
        return group ? [group] : [];
      }),
    );
    const group = [...joined.flat(), entry];
    for (const old of joined) groups.splice(groups.indexOf(old), 1);
    groups.push(group);
    for (const { producer, consumers } of group) {
      for (const id of consumers) {
        if (id !== producer && resourceById.has(id)) groupOf.set(id, group);
      }
    }
  }
  return groups;
}

/**
 * Orders the turns of a chain by the graph as it is before the chain is
 * added. Each turn starts after the end of the turn before it, so a turn
 * goes after every turn whose start its end waits for. Among the turns that
 * can go next, the one whose start comes first in a topological order goes
 * first. When none can, the turn whose start comes first goes next anyway.
 * This happens when a cascade nests one turn inside another so that each
 * ends after the other starts. Every order then makes a loop that the graph
 * without the chain does not have, and the fallback to "delete before"
 * removes it as any other.
 */
function chainOrder<T extends { start: string; end: string }>(
  nodes: Map<string, ApplyGraphNode>,
  turns: T[],
): T[] {
  if (turns.length < 2) return turns;
  const rank = new Map(topologicalOrder(nodes).map((id, index) => [id, index]));
  const dependents = new Map<string, string[]>();
  for (const node of nodes.values()) {
    for (const { id } of node.after) {
      dependents.set(id, [...(dependents.get(id) ?? []), node.id]);
    }
  }
  // The nodes that wait for the start of each turn, through any edges.
  const waitsForStart = new Map<string, Set<string>>();
  for (const { start } of turns) {
    if (waitsForStart.has(start)) continue;
    waitsForStart.set(
      start,
      reached(start, (id) => dependents.get(id) ?? []),
    );
  }
  const left = [...turns].sort(
    (a, b) => rank.get(a.start)! - rank.get(b.start)!,
  );
  const ordered: T[] = [];
  while (left.length > 0) {
    const next =
      left.find(
        (turn) =>
          !left.some(
            (other) =>
              other !== turn && waitsForStart.get(other.start)!.has(turn.end),
          ),
      ) ?? left[0]!;
    ordered.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return ordered;
}

/**
 * Chains the nodes of each list: each node waits for the node before it, by
 * a topological order of the graph as it is before any chain is added.
 */
function chain(nodes: Map<string, ApplyGraphNode>, lists: string[][]): void {
  if (lists.every((list) => list.length < 2)) return;
  const rank = new Map(topologicalOrder(nodes).map((id, index) => [id, index]));
  for (const list of lists) {
    const sorted = [...list].sort((a, b) => rank.get(a)! - rank.get(b)!);
    for (let index = 1; index < sorted.length; index += 1) {
      waitFor(nodes, sorted[index]!, after(sorted[index - 1]!, "ordering"));
    }
  }
}

/** The IDs of the nodes that node `id` waits for directly. */
const earlierOf =
  (nodes: Map<string, ApplyGraphNode>) =>
  (id: string): string[] =>
    nodes.get(id)?.after.map((edge) => edge.id) ?? [];

/**
 * The IDs that `next` reaches from `id` in one or more steps. With
 * `earlierOf`, these are the nodes that `id` waits for through any edges.
 */
function reached(
  id: string,
  next: (id: string) => readonly string[],
): Set<string> {
  const seen = new Set<string>();
  const pending = [id];
  while (pending.length > 0) {
    for (const other of next(pending.pop()!)) {
      if (seen.has(other)) continue;
      seen.add(other);
      pending.push(other);
    }
  }
  return seen;
}

/**
 * The IDs of the nodes, each after the nodes it waits for, and otherwise in
 * the order they were added. A node in a cycle, and every node after one,
 * is left out.
 */
function topologicalOrder(nodes: Map<string, ApplyGraphNode>): string[] {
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
  return order;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
