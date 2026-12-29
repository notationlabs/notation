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
import { collectDependents, dependentsIndex } from "./dependency-graph";
import { replaceOrder } from "./physical-names";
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
 *   the value of a source. In a batch, it acts for each consumer of the
 *   resource whose turn is in the batch.
 * - `early`: in a batch, applies what the resource's `decide` decided, or
 *   its `full-decide` with `full`, before the batch's `obtain` nodes, if the
 *   decision receives no credential from them and deletes nothing first.
 * - `refresh`: runs after the `obtain` nodes of the turn of `consumer`, in
 *   its `full-decide` phase when `full` is set. It updates the resource
 *   when its record has an older version of a credential than the one that
 *   those `obtain` nodes left, with the new versions of all of them in the
 *   same update. It also runs when the resource failed or was blocked, and
 *   then changes only its credentials.
 * - `repair`: decides the resource again after a `refresh` or `repair` node
 *   in `reads` changed a resource that it depends on, as it may have read an
 *   output from before that change.
 */
export type ApplyNodeKind =
  | "decide"
  | "replace-delete"
  | "apply"
  | "full-decide"
  | "full"
  | "del-for"
  | "obtain"
  | "early"
  | "refresh"
  | "repair";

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
   * For `obtain`: the consumer whose operation receives the credentials, or
   * the first one of a batch. For `refresh`: the consumer whose turn's
   * `obtain` nodes it follows, or the first one of a batch.
   */
  consumer?: string;
  /**
   * For `obtain`: the node acts on the `full-decide` of `consumer`, a
   * placeholder. For `early`: on the `full-decide` of its own resource. For
   * `refresh`: it follows the `obtain` nodes of such a turn.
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
   * For `refresh` after a batch of several turns: the consumers of the
   * batch, in whose turns its `obtain` nodes act.
   */
  batch?: string[];
  /**
   * For `refresh`: the `obtain` nodes of the turn it follows. The chain of
   * the resource's record can make it wait for other `obtain` nodes too.
   */
  obtains?: string[];
  /**
   * For `repair`: the `refresh` and `repair` nodes of the resources that the
   * resource depends on. It also waits for other nodes.
   */
  reads?: string[];
  after: { id: string; kind: ApplyEdgeKind }[];
};

/**
 * The resources in code that take a credential of `producer`. `rotates` is
 * set when an `obtain` node can rotate one of them, so that earlier
 * consumers need a `refresh` node. `single` is set when the producer has no
 * other credential, so that its consumers can share a batch.
 */
export type CredentialConsumers = {
  producer: string;
  consumers: string[];
  rotates: boolean;
  single?: boolean;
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
  /**
   * For each resource Y, the placeholders that can still use Y, or a record
   * that Y's cascade deletes, when a delete-first replace of Y runs. Deploy
   * and plan must refuse the replace if one of them does. See
   * `placeholderUseError`.
   */
  placeholderUses: Map<string, PlaceholderUse[]>;
};

/**
 * An edge of a placeholder's current instance to a record, `deleted`, whose
 * delete it blocks. The placeholder's apply node removes the edge only if it
 * creates or replaces the placeholder.
 */
export type PlaceholderUse = { placeholder: string; deleted: string };

/**
 * The error for a delete-first replace of `replaced` that has to delete
 * records that placeholders still use.
 */
export function placeholderUseError(
  replaced: string,
  uses: PlaceholderUse[],
): ResourceCycleError {
  const each = uses.map(
    ({ placeholder, deleted }) =>
      `${placeholder} still uses ${deleted} and blocks its delete`,
  );
  const placeholders = unique(uses.map(({ placeholder }) => placeholder));
  const list = listIds(placeholders.map((id) => ({ id })));
  return new ResourceCycleError(
    `Deploy cannot replace ${replaced}, which is in a cycle with ${list}: ${each.join(", and ")}. ` +
      `Deploy can update ${list} only after it has replaced ${replaced}. ` +
      `First deploy a version of the code in which ${list} no longer uses ${listIds(unique(uses.map(({ deleted }) => deleted)).map((id) => ({ id })))}, and ${replaced} is not in the cycle. Then deploy this version.`,
  );
}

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
  }: Pick<ApplyGraphNode, "replaced" | "consumer" | "full"> = {},
): string {
  const others = [replaced, consumer].filter(
    (id): id is string => id !== undefined,
  );
  return [
    kind,
    ...[resourceId, ...others].map(encodeURIComponent),
    ...(full ? ["full"] : []),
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
 * Let Y be a resource that has a record and that a replace deletes first. A
 * record D blocks the delete of Y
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
 * `P:apply` keeps an existing placeholder P as it is, so it does not make P
 * count as applied when P's current instance has an edge that blocks a
 * delete and that its code does not have. Only `P:full` does then. The
 * exception is a Y that P reaches in code, such as a Y that joins P's cycle:
 * `P:full` comes after `Y:apply`, so `P:apply` is enough for the order.
 * Whether P still uses Y then depends on whether `P:apply` replaced P, which
 * is not known when the graph is built. `placeholderUses` lists these
 * placeholders, and `Y:decide` refuses a delete-first replace of Y if P
 * still uses Y, or another record that the replace deletes.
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
 * them switches only pairs whose `del-for` node is on a loop. It searches
 * each group of connected loops by itself, in graphs without the cascades
 * of the other groups, so a group without an order does not affect another
 * (see `PairSearch`). The groups share `FALLBACK_SEARCH_LIMIT` graphs. A
 * group that the search has not ordered when they run out gives up: the
 * loop of its first graph then makes its cascades unorderable, as below.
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
 * Turns that can run at once share a batch, which takes the place of one
 * turn in the chain. A batch has one `obtain` node for each producer P:
 *
 *     Ci:decide ─▶ Ci:early ─▶ P:obtain ─▶ Ci:replace-delete, Ci:apply
 *
 * `P:obtain` waits for the decide and early nodes of every turn of the batch
 * that takes P's credential, and rotates nothing if one of them did not
 * finish. Consecutive turns share a batch when none of them acts before
 * another one decides, and each takes a credential of one producer, which
 * has a single credential (`single`). Any other turn is a batch of its own.
 * If its consumer took two credentials and the second rotation failed, the
 * consumer would be left with a revoked value of the first.
 *
 * The chain without batches decides which pairs fall back to "delete before"
 * and which cascades are unorderable, so batches change neither. If the same
 * graph with batches has a loop, deploy uses the chain.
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
 * A refresh node can change an output that another resource has already
 * read. Nothing can order the two when the turn that the refresh follows is
 * of a resource that depends on the reader. So each resource X that depends
 * on a resource with a `refresh` node, directly or through others, has one
 * `X:repair` node. It waits for the `refresh` and `repair` nodes of the
 * resources that X depends on, and for every other node of X, of those
 * resources, and of the resources that depend on X, as X can be replaced.
 * The other members of a cycle read only outputs of a placeholder that an
 * update keeps, so a member does not wait for the `repair` node of a
 * placeholder of its cycle. Only `repair` nodes wait for `repair` nodes, in
 * the order of the dependencies, so they close no loop and add no refusal.
 *
 * A loop that has no "apply before" pair on it, but goes through the
 * cascade of a replace, makes that cascade unorderable: the graph is built
 * again without it, and `unorderable` holds its `ResourceCycleError`,
 * naming the resources. A failed deploy can leave such a state, for a
 * replace that the next deploy may not decide. Any other loop without such
 * a pair throws the error.
 */
export function buildApplyGraph(opts: ApplyGraphOptions): ApplyGraph {
  const search = new PairSearch(opts);
  const chain = search.run();
  // The batches change no pair and no unorderable cascade, which the chain
  // decided. Plan and deploy both build the graph here, so they agree.
  let batched: Constructed | undefined;
  if (opts.credentials?.some(canBatch)) {
    if (opts.stats) opts.stats.graphs += 1;
    batched = constructApplyGraph(
      opts,
      new Set(search.switched()),
      new Set(search.unorderable.keys()),
      { batches: true },
    );
  }
  const { nodes, placeholderUses } = batched && !batched.loop ? batched : chain;
  if (batched && opts.stats) opts.stats.batched = !batched.loop;
  addRepairNodes(nodes, opts.units);
  if (opts.stats) {
    opts.stats.groups = search.groups;
    opts.stats.merges = search.merges;
    opts.stats.switched = search.switched();
  }
  return {
    nodes: topologicalOrder(nodes).map((id) => nodes.get(id)!),
    unorderable: search.unorderable,
    placeholderUses,
  };
}

/**
 * The most graphs that the search for pairs to switch builds, for all
 * groups of loops together, before it gives up on the groups that it has
 * not ordered. The search of a group grows exponentially with the pairs on
 * its loops, and no random state has needed more than a few hundred.
 */
export const FALLBACK_SEARCH_LIMIT = 1000;

type Constructed = ReturnType<typeof constructApplyGraph>;

/**
 * A loop of a graph: the resources of its nodes, the resources whose
 * cascades it goes through, and whether it goes through the turns of a
 * credential chain.
 */
type FoundLoop = { ids: string[]; replaced: string[]; inTurns: boolean };

/**
 * A group of connected loops, as the resources Y whose cascades the loops
 * go through. A pair `[D, Y]` belongs to the cascade of Y, so no two groups
 * have a pair in common.
 */
type LoopGroup = {
  replaced: Set<string>;
  /** The sets of pairs to try, breadth first, and those queued so far. */
  queue: string[][];
  queued: Set<string>;
  /** The loops through which the group was found. */
  found: FoundLoop;
  /** The loop of the group's first graph, and of its first dead end. */
  first?: FoundLoop;
  stuck?: FoundLoop;
  /** The pairs that remove the group's loops, once the search found them. */
  switched?: string[];
  /** The cascades that were unorderable when it found them. */
  leftOut?: number;
};

/**
 * The search for pairs to switch to "delete before". See "Apply Graph" in
 * `docs/internals/durable-execution.md`.
 *
 * 1. Build the graph with the pairs of every group that is ordered, without
 *    the cascades in `unorderable`. If it has no loop, it is the result.
 * 2. Otherwise, each set of connected loops joins the groups whose cascades
 *    it goes through into one group, with the cascades that are in no
 *    group. If the loops go through the cascades of a single group, which
 *    has no loop without the other groups, the switches of the other groups
 *    close them, and all groups are joined. A joined group is searched again
 *    from the start.
 * 3. Search the groups that are not ordered, one graph each in turn, each
 *    in graphs without the cascades of the other groups. A group's search
 *    is breadth first, from no pairs switched: each graph that has a loop
 *    queues a set for each "apply before" pair on that loop, with that pair
 *    switched as well. Loops that are not connected to the group's loops go
 *    through cascades of no group, which become groups of their own. A group
 *    whose queue runs out has a loop that no switch removes, and the
 *    cascades on the loop of its first dead end become unorderable. Then go
 *    back to step 1.
 *
 * All groups share `FALLBACK_SEARCH_LIMIT` graphs, which count those of
 * steps 1 and 3. Once the search has built them all, each group that it
 * has not ordered gives up: the cascades on the loop of its first graph
 * become unorderable. From then on, step 1 makes the cascades on a loop that
 * it finds unorderable, and builds the graph again. Each such graph leaves
 * out more cascades, so the search ends.
 */
class PairSearch {
  readonly unorderable = new Map<string, ResourceCycleError>();
  groups = 0;
  merges = 0;
  #groups: LoopGroup[] = [];
  #built = 0;
  readonly #limit: number;
  // The last graph built: a group's first graph is often the graph of
  // step 1, and the graph of step 1 the last graph of a group.
  #last?: { key: string; graph: Constructed };

  constructor(private readonly opts: ApplyGraphOptions) {
    this.#limit = Math.max(
      1,
      opts.fallbackSearchLimit ?? FALLBACK_SEARCH_LIMIT,
    );
  }

  /** The pairs that the ordered groups switch. */
  switched(): string[] {
    return this.#groups.flatMap(({ switched }) => switched ?? []).sort();
  }

  run(): Constructed {
    for (;;) {
      const graph = this.#construct(this.switched(), [
        ...this.unorderable.keys(),
      ]);
      if (!graph.loop) return graph;
      const components = loopComponents(graph);
      if (this.#exhausted || !this.#join(components)) {
        // No budget is left, or joining would search the same group
        // again, so the cascades on the loop are left out. Each graph of
        // step 1 then leaves out more.
        this.#giveUp(
          foundLoop(graph, graph.loop),
          Math.min(this.#built, this.#limit),
        );
        continue;
      }
      this.#search();
    }
  }

  get #exhausted() {
    return this.#built >= this.#limit;
  }

  #construct(switched: string[], leftOut: string[]): Constructed {
    const key = JSON.stringify([switched, [...leftOut].sort()]);
    if (this.#last?.key === key) return this.#last.graph;
    this.#built += 1;
    if (this.opts.stats) this.opts.stats.graphs += 1;
    const graph = constructApplyGraph(
      this.opts,
      new Set(switched),
      new Set(leftOut),
    );
    this.#last = { key, graph };
    return graph;
  }

  /**
   * Makes the cascades on `found` unorderable, or refuses the whole deploy
   * if it goes through none.
   */
  #giveUp(found: FoundLoop, capped?: number) {
    if (found.replaced.length === 0) {
      throw loopError(found, { refuses: true });
    }
    const error = loopError(found, { capped });
    for (const id of found.replaced) this.unorderable.set(id, error);
  }

  /**
   * Step 2. Returns false, and changes nothing, if the loops would make one
   * group again of a group that has no loop by itself since the cascades
   * in `unorderable` last changed: its search would end as before.
   */
  #join(components: Component[]): boolean {
    let groups = [...this.#groups];
    const joinedAll = (component: Component) => {
      const on = groups.filter((group) =>
        component.replaced.some((id) => group.replaced.has(id)),
      );
      const fresh = component.replaced.some((id) =>
        on.every((group) => !group.replaced.has(id)),
      );
      return on.length === 1 && !fresh;
    };
    if (components.some(joinedAll)) {
      const [only] = groups;
      // A guard, which no test reaches: a single group that was ordered with
      // the cascades in `unorderable` as they are now has the graph of step
      // 1, which then has no loop. If it was reached, joining would search
      // the same group again, so the search stops instead.
      if (groups.length === 1 && only!.leftOut === this.unorderable.size) {
        return false;
      }
      // Every loop joins one group.
      components = [
        {
          ...components[0]!,
          replaced: unique([
            ...groups.flatMap(({ replaced }) => [...replaced]),
            ...components.flatMap(({ replaced }) => replaced),
          ]),
        },
      ];
    }
    for (const component of components) {
      const on = groups.filter((group) =>
        component.replaced.some((id) => group.replaced.has(id)),
      );
      if (on.length > 0) this.merges += 1;
      groups = [
        ...groups.filter((group) => !on.includes(group)),
        this.#group(
          [
            ...on.flatMap(({ replaced }) => [...replaced]),
            ...component.replaced,
          ],
          component,
        ),
      ];
    }
    this.#groups = groups;
    return true;
  }

  #group(replaced: Iterable<string>, found: FoundLoop): LoopGroup {
    this.groups += 1;
    return {
      replaced: new Set(replaced),
      queue: [[]],
      queued: new Set([""]),
      found,
    };
  }

  /**
   * Step 3: searches the groups that are not ordered, one graph each in
   * turn, until each is ordered or has no order, or the budget runs out.
   */
  #search() {
    for (;;) {
      const open = this.#groups.filter(({ switched }) => !switched);
      if (open.length === 0) return;
      for (const group of open) {
        if (!this.#groups.includes(group)) continue;
        if (this.#exhausted) {
          for (const left of this.#groups.filter(({ switched }) => !switched)) {
            this.#drop(left);
            this.#giveUp(left.first ?? left.found, this.#limit);
          }
          return;
        }
        this.#step(group);
      }
    }
  }

  #drop(group: LoopGroup) {
    this.#groups = this.#groups.filter((other) => other !== group);
  }

  /** Builds the next graph of a group's search. */
  #step(group: LoopGroup) {
    const switched = group.queue.shift();
    if (!switched) {
      // Every set of pairs leaves a loop, so the group has no order.
      this.#drop(group);
      this.#giveUp(group.stuck!);
      return;
    }
    const leftOut = [
      ...this.unorderable.keys(),
      ...this.#groups.flatMap((other) =>
        other === group ? [] : [...other.replaced],
      ),
    ];
    const graph = this.#construct(switched, leftOut);
    if (!graph.loop) {
      group.switched = switched;
      group.leftOut = this.unorderable.size;
      return;
    }
    const components = loopComponents(graph);
    const foreign = components.filter(
      ({ replaced }) =>
        replaced.length > 0 && replaced.every((id) => !group.replaced.has(id)),
    );
    if (foreign.length > 0) {
      // Loops of cascades of no group. Each becomes a group of its own, and
      // this group builds the same set again without them.
      for (const component of foreign) {
        this.#groups.push(this.#group(component.replaced, component));
      }
      group.queue.unshift(switched);
      return;
    }
    for (const { replaced } of components) {
      for (const id of replaced) group.replaced.add(id);
    }
    const found = foundLoop(graph, graph.loop);
    group.first ??= found;
    const pairs = unique(
      graph.loop.flatMap((id) => graph.applyBefore.get(id) ?? []),
    );
    if (pairs.length === 0) group.stuck ??= found;
    for (const pair of pairs) {
      const next = [...switched, pair].sort();
      if (group.queued.has(next.join())) continue;
      group.queued.add(next.join());
      group.queue.push(next);
    }
  }
}

/** The loop `loop` of `graph`, as `FoundLoop`. */
function foundLoop(graph: Constructed, loop: string[]): FoundLoop {
  return {
    ids: unique(loop.map((id) => graph.nodes.get(id)!.resourceId)),
    replaced: replacedOn(graph.nodes, loop),
    inTurns: Boolean(graph.inTurns),
  };
}

/** A set of connected loops of a graph, as `FoundLoop`. */
type Component = FoundLoop;

/**
 * The sets of connected loops of `graph`: its strongly connected
 * components that have a loop. Each node of one waits for each other node
 * of it, through any edges.
 */
function loopComponents(graph: Constructed): Component[] {
  const { nodes } = graph;
  // Tarjan's algorithm, without recursion, as a graph can be deep.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: Component[] = [];
  let counter = 0;
  for (const start of nodes.keys()) {
    if (index.has(start)) continue;
    const path: [string, number][] = [[start, 0]];
    index.set(start, counter);
    low.set(start, counter++);
    stack.push(start);
    onStack.add(start);
    while (path.length > 0) {
      const top = path.at(-1)!;
      const [id] = top;
      const edges = nodes.get(id)?.after ?? [];
      if (top[1] < edges.length) {
        const next = edges[top[1]++]!.id;
        if (!nodes.has(next)) continue;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter++);
          stack.push(next);
          onStack.add(next);
          path.push([next, 0]);
        } else if (onStack.has(next)) {
          low.set(id, Math.min(low.get(id)!, index.get(next)!));
        }
        continue;
      }
      path.pop();
      const parent = path.at(-1)?.[0];
      if (parent !== undefined) {
        low.set(parent, Math.min(low.get(parent)!, low.get(id)!));
      }
      if (low.get(id) !== index.get(id)) continue;
      const members: string[] = [];
      for (;;) {
        const member = stack.pop()!;
        onStack.delete(member);
        members.push(member);
        if (member === id) break;
      }
      const looped =
        members.length > 1 ||
        nodes.get(id)!.after.some((edge) => edge.id === id);
      if (!looped) continue;
      components.push({
        ids: unique(members.map((member) => nodes.get(member)!.resourceId)),
        replaced: replacedOn(nodes, members),
        inTurns: Boolean(graph.inTurns),
      });
    }
  }
  return components;
}

/**
 * The resources whose cascades the nodes `ids` are in. Each edge that a
 * cascade adds goes to or from one of its `del-for` nodes.
 */
function replacedOn(
  nodes: Map<string, ApplyGraphNode>,
  ids: Iterable<string>,
): string[] {
  return unique([...ids].flatMap((id) => nodes.get(id)!.replaced ?? []));
}

type ApplyGraphOptions = {
  units: DeployUnit[];
  records: StateNode[];
  registry: ResourceRegistry;
  /** The consumers of the credentials of each producer in code. */
  credentials?: CredentialConsumers[];
  /** The IDs of the resources that the user asked to replace. */
  requested?: ReadonlySet<string>;
  /** Overrides `FALLBACK_SEARCH_LIMIT`, for tests. */
  fallbackSearchLimit?: number;
  /**
   * Filled in for tests and benchmarks: the graphs that the build
   * constructs, the groups of loops that it searches, the times it joins
   * groups, the pairs that it switches to "delete before", and, when some
   * turns could share a batch, whether the graph has batches or fell back
   * to the chain.
   */
  stats?: {
    graphs: number;
    groups?: number;
    merges?: number;
    switched?: string[];
    batched?: boolean;
  };
};

/**
 * The error for a loop in the apply graph that no fallback removes. Apart
 * from `capped`, the random tests find one only in states where a record
 * keeps a retired instance that an earlier deploy did not delete, or where
 * the replaced resource joins a cycle. See "Apply Graph" in `docs/internals/durable-execution.md`.
 *
 * @param refuses Deploy refuses before any change.
 * @param capped The number of graphs after which the search for pairs to
 *   switch gave up, so the loop may have an order that it did not find.
 */
function loopError(
  { ids, replaced, inTurns }: FoundLoop,
  { refuses = false, capped }: { refuses?: boolean; capped?: number },
): ResourceCycleError {
  const list = (ids: string[]) => listIds(ids.map((id) => ({ id })));
  const subject = `Deploy cannot order the changes to ${list(ids)}${replaced.length > 0 ? ` for a delete-first replace of ${list(replaced)}` : ""}: `;
  const cause = inTurns
    ? "some of them take credentials that deploy can rotate, one at a time, and these turns form a loop with the deletes that their records in state block"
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
      `If a retired instance is left from an earlier deploy, deploy the previous version of the code to delete it, then deploy this version. The deploy of the previous version can report a failure and still delete the retired instance, so deploy this version after it even when it fails.`,
  );
}

/**
 * Builds the graph of `buildApplyGraph`, with "delete before" for the pairs
 * of a dependent and a replaced resource in `deleteBefore`, and without the
 * cascades of the resources in `leftOut`. Returns the
 * graph, the pair of each `del-for` node that is "apply before", and the
 * nodes of a loop if the graph has one, with `inTurns` if the loop goes
 * through the turns of a credential chain.
 */
export function constructApplyGraph(
  opts: ApplyGraphOptions,
  deleteBefore: ReadonlySet<string>,
  leftOut: ReadonlySet<string>,
  { batches = false }: { batches?: boolean } = {},
): {
  nodes: Map<string, ApplyGraphNode>;
  applyBefore: Map<string, string>;
  placeholderUses: ApplyGraph["placeholderUses"];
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
  // Whether the current instance of a placeholder has an edge that blocks a
  // delete and that its code does not have. Its apply node keeps an existing
  // placeholder as it is, so only its full node removes the edge.
  const keepsStaleEdge = (placeholder: BaseResource) => {
    const inCodeIds = getDependencyIds(placeholder);
    return (currentEdges.get(placeholder.id) ?? []).some(
      (dependency) =>
        !inCodeIds.includes(dependency) &&
        blocksDelete(placeholder.id, dependency),
    );
  };
  // The pair of each `del-for` node that is "apply before".
  const applyBefore = new Map<string, string>();
  const placeholderUses: ApplyGraph["placeholderUses"] = new Map();
  // The records with an edge to each record, in state and, for the records
  // in code, in code. Each cascade follows the second only for the records
  // applied before it.
  const stateDependents = dependentsIndex(stateEdges);
  const codeDependents = dependentsIndex(
    new Map(
      records.flatMap(({ id }) => {
        const resource = resourceById.get(id);
        return resource ? [[id, getDependencyIds(resource)]] : [];
      }),
    ),
  );
  // Only a resource with a record has an instance to delete, and only a
  // record can block that delete. So a resource without a record has no
  // cascade, and each member of a cascade is a record.
  for (const replaced of resources) {
    if (!recordById.has(replaced.id) || leftOut.has(replaced.id)) {
      continue;
    }
    // A create-first replace deletes no record before it. The cleanup deletes
    // the replaced instance after every resource is applied. A cascade here
    // would only make other resources wait, and could close a loop.
    // The graph is built before the decisions, so a requested replace gets a
    // cascade even if a changed param then makes it create first. Its nodes
    // then do nothing.
    const requested = opts.requested?.has(replaced.id) ?? false;
    if (replaceOrder(replaced, requested) === "create-first") continue;
    const earlier = reached(
      applyNodeId("decide", replaced.id),
      earlierOf(nodes),
    );
    const applied = new Set(
      [...earlier].flatMap((id) => {
        const node = nodes.get(id);
        if (node?.kind !== "apply" && node?.kind !== "full") return [];
        const resource = resourceById.get(node.resourceId)!;
        // The full node of a placeholder whose code reaches Y comes after
        // Y's apply, so waiting for it would refuse every replace of Y, also
        // when the apply node replaces the placeholder. `placeholderUses`
        // covers the case where it keeps the placeholder.
        const keepsEdge =
          node.kind === "apply" &&
          isPlaceholder(resource) &&
          !reachesInCode.get(resource.id)!.has(replaced.id) &&
          keepsStaleEdge(resource);
        return keepsEdge ? [] : [node.resourceId];
      }),
    );
    // The placeholders that count as applied before their full node has run.
    const appliedOnly = [...applied].filter(
      (id) =>
        isPlaceholder(resourceById.get(id)!) &&
        !earlier.has(applyNodeId("full", id)),
    );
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
        stateDependents,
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

    const found = new Set(
      collectDependents(replaced.id, edgesById, blocks, (id) => [
        ...stateDependents(id),
        ...codeDependents(id).filter((dependent) => applied.has(dependent)),
      ]),
    );
    const cascade = records
      .filter(({ id }) => found.has(id))
      .map(({ id }) => ({
        id,
        retiredOnly: applied.has(id) && resourceById.has(id),
      }));
    if (cascade.length === 0) continue;

    const deletes = [
      replaced.id,
      ...cascade.filter((r) => !r.retiredOnly).map(({ id }) => id),
    ];
    const uses = appliedOnly.flatMap((placeholder) =>
      deletes
        .filter(
          (deleted) =>
            (currentEdges.get(placeholder) ?? []).includes(deleted) &&
            blocksDelete(placeholder, deleted),
        )
        .map((deleted) => ({ placeholder, deleted })),
    );
    const decide = applyNodeId("decide", replaced.id);
    if (uses.length > 0) {
      placeholderUses.set(replaced.id, uses);
      // Y's decide node already comes after these nodes. The edges give it
      // their outcomes.
      for (const { placeholder } of uses) {
        waitFor(
          nodes,
          decide,
          after(applyNodeId("apply", placeholder), "ordering"),
        );
      }
    }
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
    if (!isPlaceholder(resourceById.get(node.resourceId)!)) continue;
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
  // The edges that each current instance certainly has. After an update
  // whose outcome was not recorded, either version of the edges can exist,
  // and more than one such update can have run, so no edge is certain.
  const certainEdges = new Map(
    records.map((node) => [
      node.id,
      node.pendingUpdate ? [] : currentEdges.get(node.id)!,
    ]),
  );
  const currentDependents = dependentsIndex(currentEdges);
  holdBackNewEdges(nodes, resources, currentEdges, certainEdges, (id) => {
    const blocking = [
      id,
      ...collectDependents(
        id,
        currentEdges,
        (dependent, dependency) =>
          currentEdges.get(dependent)!.includes(dependency) &&
          blocksDelete(dependent, dependency),
        currentDependents,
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
  if (cascadeLoop)
    return { nodes, applyBefore, placeholderUses, loop: cascadeLoop };

  addCredentialNodes(nodes, opts.credentials ?? [], {
    resourceById,
    decidesAfter,
    isPlaceholder,
    sameUnit: (a, b) => unitOf.get(a) === unitOf.get(b),
    batches,
  });

  // A chain can nest one turn inside another, which makes a loop with an
  // "apply before" pair on it. The record chains would follow no order then,
  // and could close a loop through their own edges that hides that pair.
  const credentialLoop = findLoop(nodes);
  if (credentialLoop) {
    return {
      nodes,
      applyBefore,
      placeholderUses,
      loop: credentialLoop,
      inTurns: true,
    };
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
  return {
    nodes,
    applyBefore,
    placeholderUses,
    ...(loop ? { loop, inTurns: true } : {}),
  };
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
 * @param currentEdges The edges that each current instance can have, which
 *   decide what a dependency reaches.
 * @param certainEdges The edges that it has for certain. Only these make a
 *   dependency of X not new.
 * @param staleBlockers The records Y of a resource X.
 */
function holdBackNewEdges(
  nodes: Map<string, ApplyGraphNode>,
  resources: BaseResource[],
  currentEdges: ReadonlyMap<string, readonly string[]>,
  certainEdges: ReadonlyMap<string, readonly string[]>,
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
    const recorded = certainEdges.get(resource.id);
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
    batches,
  }: {
    resourceById: Map<string, BaseResource>;
    decidesAfter: Map<string, Set<string>>;
    isPlaceholder: (resource: BaseResource) => boolean;
    sameUnit: (a: BaseResource, b: BaseResource) => boolean;
    batches: boolean;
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
    const order = topologicalOrder(nodes);
    if (order.length < nodes.size) return;
    const entryOf = new Map(group.map((entry) => [entry.producer, entry]));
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
      const turns: Turn[] = [];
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
    const turns = chainOrder(nodes, order, consumerTurns);
    const rotates = group.some((entry) => entry.rotates);
    const steps =
      batches && rotates
        ? batchTurns(nodes, turns, actsOn, (id) => canBatch(entryOf.get(id)!))
        : turns.map((turn) => [turn]);
    // The end node of each consumer whose last turn in the chain has been
    // added. Such a consumer is refreshed after each later batch that
    // obtains a credential it takes.
    const ended = new Map<string, string>();
    // The last refresh node of each consumer so far, after which its next
    // one runs, so that none takes the record back to an older version.
    const latest = new Map<string, string>();
    // The refresh nodes after the batch before, which the `obtain` nodes of
    // the next batch wait for, so that no rotation revokes a version that
    // one of them is about to send.
    let refreshes: string[] = [];
    steps.forEach((batch, index) => {
      const { consumer, full } = batch[0]!;
      const producers = unique(batch.flatMap((turn) => turn.producers));
      // Without a rotation, a turn waits for no earlier turn. See
      // `buildApplyGraph`.
      const before = rotates ? steps.slice(0, index) : [];
      for (const { start } of batch) {
        for (const { end } of before.at(-1) ?? []) {
          waitFor(nodes, start, after(end, "ordering"));
        }
        // A refresh can change an output of a consumer that a later
        // consumer takes. If that consumer decided before the refresh, it
        // could decide a replace on the old output, which its repair node
        // could not undo.
        for (const id of refreshes)
          waitFor(nodes, start, after(id, "ordering"));
      }
      // The early node of each turn of a batch of several waits for all
      // that the turn's last node waits for, except its replace-delete node:
      // it applies no decision that deletes the resource first.
      const early = new Map<string, string>();
      if (batch.length > 1) {
        for (const { consumer: id, start, end, full } of batch) {
          const node = add(
            "early",
            id,
            nodes
              .get(end)!
              .after.filter(
                (edge) => nodes.get(edge.id)!.kind !== "replace-delete",
              )
              .map((edge) => after(edge.id, edge.kind)),
            full ? { full } : {},
          );
          early.set(start, node.id);
          waitFor(nodes, end, after(node.id, "sequence"));
        }
      }
      const obtainOf = new Map<string, string>();
      for (const producer of producers) {
        const own = batch.filter((turn) => turn.producers.includes(producer));
        const shared = own.flatMap((turn) => turn.producers);
        // A single turn's `obtain` node acts only if its decide node
        // finished. A batch's acts for the consumers whose decide nodes
        // finished, and rotates nothing unless all of them did.
        const kind = batch.length === 1 ? "sequence" : "ordering";
        const node = add(
          "obtain",
          producer,
          [
            ...own.map(({ start }) => after(start, kind)),
            ...own.flatMap(({ start }) =>
              early.has(start) ? [after(early.get(start)!, "ordering")] : [],
            ),
            // The earlier turns with an `obtain` node of any producer of
            // this turn, not only of `producer`. A sibling `obtain` node
            // that may not rotate leaves the consumer blocked, so this
            // node must not rotate either.
            ...before
              .flat()
              .filter((turn) =>
                turn.producers.some((id) => shared.includes(id)),
              )
              .map(({ end }) => after(end, "ordering")),
            ...refreshes.map((id) => after(id, "ordering")),
          ],
          // Named after the first consumer of the batch that takes the
          // producer's credential.
          {
            consumer: own[0]!.consumer,
            ...(own[0]!.full ? { full: true } : {}),
          },
        );
        obtainOf.set(producer, node.id);
      }
      const obtains = [...obtainOf.values()];
      for (const { start, producers } of batch) {
        for (const id of actsOn.get(start) ?? []) {
          for (const producer of producers) {
            waitFor(nodes, id, after(obtainOf.get(producer)!, "sequence"));
          }
        }
        // The `obtain` nodes of a later group, such as a source's, run
        // before the early node too.
        if (early.has(start)) {
          actsOn.set(start, [...(actsOn.get(start) ?? []), early.get(start)!]);
        }
      }
      for (const { consumer: id, end } of batch) {
        const last = !steps
          .slice(index + 1)
          .flat()
          .some((turn) => turn.consumer === id);
        if (last) ended.set(id, end);
      }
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
            ...(batch.some((turn) => turn.end === lastEnd)
              ? { taken: true }
              : {}),
            ...(batch.length > 1
              ? { batch: unique(batch.map((turn) => turn.consumer)) }
              : {}),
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

/** Adds the `repair` nodes. See `buildApplyGraph`. */
function addRepairNodes(
  nodes: Map<string, ApplyGraphNode>,
  units: DeployUnit[],
): void {
  const add = addTo(nodes);
  const nodesOf = new Map<string, ApplyGraphNode[]>();
  // The nodes of each resource that can change its outputs after another
  // resource has read them.
  const changing = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const { resourceId } = node;
    nodesOf.set(resourceId, [...(nodesOf.get(resourceId) ?? []), node]);
    if (node.kind !== "refresh") continue;
    changing.set(resourceId, [...(changing.get(resourceId) ?? []), node.id]);
  }
  if (changing.size === 0) return;
  const dependents = new Map<string, string[]>();
  for (const resource of units.flatMap((unit) => unit.members)) {
    for (const id of getDependencyIds(resource)) {
      dependents.set(id, [...(dependents.get(id) ?? []), resource.id]);
    }
  }
  for (const { members, placeholders } of units) {
    // Each unit comes after the units it depends on, and each member after
    // the members that it depends on, apart from the placeholders.
    const ordered = [
      ...members.filter((member) => !placeholders.includes(member)),
      ...placeholders,
    ];
    for (const resource of ordered) {
      const dependencies = resource
        .getDependencies()
        .filter(
          (dependency) =>
            dependency !== resource && !placeholders.includes(dependency),
        )
        .map(({ id }) => id);
      const reads = unique(
        dependencies.flatMap((id) => changing.get(id) ?? []),
      );
      if (reads.length === 0) continue;
      const others = [
        resource.id,
        ...dependencies,
        ...(dependents.get(resource.id) ?? []),
      ].flatMap((id) => nodesOf.get(id) ?? []);
      const { id } = add(
        "repair",
        resource.id,
        unique([...reads, ...others.map((node) => node.id)]).map((id) =>
          after(id, "ordering"),
        ),
        { reads },
      );
      changing.set(resource.id, [...(changing.get(resource.id) ?? []), id]);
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
 * added, of which `order` is the topological order. Each turn starts after the end of the turn before it, so a turn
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
  order: string[],
  turns: T[],
): T[] {
  if (turns.length < 2) return turns;
  const rank = new Map(order.map((id, index) => [id, index]));
  const later = laterOf(nodes);
  // The nodes that wait for the start of each turn, through any edges.
  const waitsForStart = new Map<string, Set<string>>();
  for (const { start } of turns) {
    if (waitsForStart.has(start)) continue;
    waitsForStart.set(start, reached(start, later));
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

/** Whether turns of the producer's consumers can share a batch. */
const canBatch = ({ rotates, single, consumers }: CredentialConsumers) =>
  rotates && Boolean(single) && consumers.length > 1;

/**
 * A turn of a consumer in a credential chain: the decide node that starts
 * it, the node that ends it, and the producers that obtain in it.
 */
type Turn = {
  consumer: string;
  full: boolean;
  producers: string[];
  start: string;
  end: string;
};

/**
 * Splits the turns of a chain, in their order, into batches of consecutive
 * turns that can run at once. `actsOn` gives the nodes that act on the
 * decision of a turn, by its start. See `buildApplyGraph`.
 */
function batchTurns(
  nodes: Map<string, ApplyGraphNode>,
  turns: Turn[],
  actsOn: ReadonlyMap<string, string[]>,
  canBatch: (producer: string) => boolean,
): Turn[][] {
  const earlier = earlierOf(nodes);
  const waitsFor = new Map(
    turns.map((turn) => [turn, reached(turn.end, earlier)]),
  );
  // Every node that acts on a decision of the batch runs after its `obtain`
  // nodes, which wait for the decide and early nodes of the batch.
  const actsBefore = (a: Turn, b: Turn) =>
    (actsOn.get(a.start) ?? []).some((id) => waitsFor.get(b)!.has(id));
  // A consumer that takes the credentials of several producers keeps its
  // turns to itself: if one rotation failed after another, it would be
  // left with a revoked value of the first.
  const alone = ({ consumer, producers }: Turn) =>
    !producers.every(canBatch) ||
    turns.some(
      (turn) =>
        turn.consumer === consumer &&
        unique([...turn.producers, ...producers]).length > 1,
    );
  const batches: Turn[][] = [];
  for (const turn of turns) {
    const batch = batches.at(-1);
    const joins =
      batch &&
      ![turn, ...batch].some(alone) &&
      !batch.some(
        (other) =>
          other.consumer === turn.consumer ||
          actsBefore(other, turn) ||
          actsBefore(turn, other),
      );
    if (joins) batch.push(turn);
    else batches.push([turn]);
  }
  return batches;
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

/** The IDs of the nodes that wait for node `id` directly. */
function laterOf(
  nodes: Map<string, ApplyGraphNode>,
): (id: string) => readonly string[] {
  const later = new Map<string, string[]>();
  for (const node of nodes.values()) {
    for (const { id } of node.after) {
      const waiting = later.get(id);
      if (waiting) waiting.push(node.id);
      else later.set(id, [node.id]);
    }
  }
  return (id) => later.get(id) ?? [];
}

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
  const ids = [...nodes.keys()];
  const position = new Map(ids.map((id, index) => [id, index]));
  // By position: the number of distinct nodes that each node waits for, and
  // the nodes that wait for it.
  const waiting = new Array<number>(ids.length).fill(0);
  const dependents: number[][] = ids.map(() => []);
  for (const [index, node] of [...nodes.values()].entries()) {
    // An edge to a node that the graph does not have is never satisfied.
    const earlier = new Set(node.after.map(({ id }) => position.get(id) ?? -1));
    waiting[index] = earlier.size;
    for (const other of earlier) if (other >= 0) dependents[other]!.push(index);
  }
  // The ready nodes, as a binary heap of positions, so that the next node
  // is the one added first.
  const ready: number[] = [];
  const push = (value: number) => {
    let index = ready.push(value) - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (ready[parent]! <= value) break;
      ready[index] = ready[parent]!;
      index = parent;
    }
    ready[index] = value;
  };
  const pop = (): number => {
    const top = ready[0]!;
    const last = ready.pop()!;
    if (ready.length > 0) {
      let index = 0;
      for (;;) {
        let child = 2 * index + 1;
        if (child >= ready.length) break;
        if (child + 1 < ready.length && ready[child + 1]! < ready[child]!)
          child++;
        if (ready[child]! >= last) break;
        ready[index] = ready[child]!;
        index = child;
      }
      ready[index] = last;
    }
    return top;
  };
  for (const [index, count] of waiting.entries()) if (count === 0) push(index);
  const order: string[] = [];
  while (ready.length > 0) {
    const index = pop();
    order.push(ids[index]!);
    for (const dependent of dependents[index]!) {
      if (--waiting[dependent]! === 0) push(dependent);
    }
  }
  return order;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
