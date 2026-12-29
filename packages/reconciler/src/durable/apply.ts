/**
 * Deploy's apply graph, run as a `step.dag`. See `buildApplyGraph` for its
 * nodes and edges.
 */
import { createHash } from "node:crypto";
import {
  isCredentialSource,
  type BaseResource,
  type DurableObject,
  type ResourceClass,
} from "@notation/resource";
import {
  isCreatingRecord,
  VersionConflict,
  type StateNode,
} from "@notation/state";
import type { DagNode } from "@notation/durable";
import { sortedJson } from "@notation/utils";
import {
  buildApplyGraph,
  placeholderUseError,
  type ApplyGraph,
  type ApplyGraphNode,
  type PlaceholderUse,
} from "../apply-graph";
import {
  credentialConsumers,
  getCredentialVersions,
  holdsCredential,
  setRecordedOutput,
} from "../credentials";
import {
  ResourceCycleError,
  isCycle,
  listIds,
  orderDeployUnits,
  type DeployUnit,
} from "../cycles";
import { eventContext, type ReplaceOrder } from "../events";
import { requestedIds } from "../overrides";
import { keepsResource, recordedEdges } from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import {
  DEFAULT_CONCURRENCY,
  settle,
  throwIfFailed,
  type NodeOutcome,
} from "./graph";
import {
  applyDecided,
  decideResource,
  deleteResource,
  deleteRetiredOf,
  deletesFirst,
  instantiateRecord,
  refreshResource,
  renewCredentials,
  replaceDelete,
  withObtainedVersions,
  type Decided,
} from "./reconcile";
import { checkReplacementSources } from "./source";
import { obtainCredentials } from "./credentials";
import {
  durableEmitter,
  reportOutcome,
  scopeStep,
  type DurableStepRunner,
} from "./step";
import type { DeployContext } from "./types";
import type { DurableStep } from "./sdk";

/**
 * What a node of the apply graph returns. `decided` is what the resource's
 * decide node decided, which its later nodes pass on. `deleted` is set by a
 * delete node that removed its record.
 */
type ApplyOutcome =
  | {
      status: "done";
      decided?: Decided;
      deleted?: boolean;
      /**
       * Set by an `obtain` node: the versions of the producer's credentials
       * after the node ran, by `credentialKey`, and whether it rotated one.
       *
       * Unlike the other fields, this is not fixed by the node's steps. The
       * node skips a credential whose value deploy already has in memory. A
       * redelivery starts with no values in memory, so it can rotate where
       * the first delivery did not, and return other versions. A reader must
       * not treat it as a replay of an earlier delivery. For this reason the
       * refresh nodes put the versions in their step keys, and a `taken`
       * refresh reads the record even when no credential was rotated.
       */
      obtained?: { versions: Record<string, string>; rotated: boolean };
      /** Set by an `early` node that applied the decision. */
      applied?: boolean;
      /**
       * Set by a `refresh` or `repair` node that may have changed its
       * resource, in this delivery or an earlier one: a name for the change,
       * which differs when a later delivery makes another.
       */
      changed?: string;
      /**
       * Set with `changed`: the consumers in whose turns deploy obtained the
       * versions that led to the change. They come from the graph, so a
       * redelivery returns the same. See `LateCause`.
       */
      turns?: string[];
    }
  | { status: "failed"; error: unknown }
  /**
   * The node did not act. `after` names the resources whose nodes failed or
   * were blocked, and is empty when the node's own resource failed.
   */
  | { status: "blocked"; after: string[] };

const done: ApplyOutcome = { status: "done" };

/** The resources that validate found that deploy creates or replaces. */
export type PlannedChanges = [id: string, change: "create" | ReplaceOrder][];

/**
 * Creates, updates and replaces the resources in code, each as soon as the
 * resources it depends on are applied. A node whose operation fails does not
 * stop the others. The nodes that need it do not act, and every other node
 * runs. Once the graph has run, throws for every failed and blocked resource
 * together.
 */
export async function* apply(
  step: DurableStep,
  opts: DeployContext,
  /**
   * Null when a version up to 0.40 validated the deploy, and this version
   * continues it. That version can have finished the graph, and a finished
   * graph takes no new steps. So the steps that this version added are left
   * out, except where a node can tell that the old version did not reach it.
   */
  changes: PlannedChanges | null,
): AsyncGenerator<any, void, any> {
  const units = orderDeployUnits(opts.resources);
  const registry = workflowRegistry(opts);
  // Lists state only when a class blocks the delete of another class,
  // because only then must records be deleted first. Listing state copies
  // every record into the journal.
  const blockable = [...registry.values()].some(
    (Class) => Class.blocksDeleteOf.length > 0,
  );
  const records = blockable
    ? yield* step.run("notation:apply:list", () => opts.state.values())
    : [];
  const graph = buildApplyGraph({
    units,
    records,
    registry,
    credentials: credentialConsumers(opts.resources),
    requested: requestedIds(opts.overrides),
  });
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const resourceById = new Map(opts.resources.map((r) => [r.id, r]));
  const recordById = new Map(records.map((record) => [record.id, record]));
  const unitOf = new Map<BaseResource, DeployUnit>();
  for (const unit of units) {
    for (const member of unit.members) unitOf.set(member, unit);
  }
  // The records that a delete-first replace of each resource deletes
  // first, by the ID of the resource.
  const cascades = new Map<string, Set<string>>();
  for (const { kind, resourceId, replaced, retiredOnly } of graph.nodes) {
    if (kind !== "del-for" || retiredOnly) continue;
    cascades.set(
      replaced!,
      (cascades.get(replaced!) ?? new Set()).add(resourceId),
    );
  }
  const recreated = new Set<string>();
  const consumers = new Set<string>();
  for (const [id, order] of changes ?? []) {
    recreated.add(id);
    if (order !== "create") consumers.add(id);
    if (order !== "delete-first") continue;
    for (const child of cascades.get(id) ?? []) {
      recreated.add(child);
      consumers.add(child);
    }
  }
  if (consumers.size) {
    const sources = yield* checkReplacementSources(
      scopeStep(step, "notation:replacement-sources"),
      opts,
      opts.resources.filter((r) => consumers.has(r.id)),
      recreated,
    );
    opts = { ...opts, sources };
  }
  const run = (node: ApplyGraphNode, results: ApplyOutcome[]) => {
    const earlier = node.after.map((edge, index) => ({
      ...edge,
      node: nodeById.get(edge.id)!,
      outcome: results[index]!,
    }));
    const resource = resourceById.get(node.resourceId);
    const unit = resource && unitOf.get(resource);
    const cycle = unit && isCycle(unit) ? unit : undefined;
    const placeholder = Boolean(cycle?.placeholders.includes(resource!));
    const scope = (suffix = "", stateKey?: string) =>
      scopeStep(
        step,
        `notation:deploy:${encodeURIComponent(node.resourceId)}${suffix}`,
        stateKey,
      );
    const own = scope(placeholder ? ":placeholder" : "");
    switch (node.kind) {
      case "decide":
        return decideNode(own, opts, resource!, earlier, {
          cycle,
          placeholder,
          // Kept in storage order.
          cascade: records.filter(({ id }) =>
            cascades.get(node.resourceId)?.has(id),
          ),
          recreated,
          unorderable: graph.unorderable.get(node.resourceId),
          placeholderUses: graph.placeholderUses.get(node.resourceId),
        });
      case "replace-delete":
        return replaceDeleteNode(own, opts, earlier);
      case "obtain": {
        const key = `obtain:${encodeURIComponent(node.consumer!)}${node.full ? ":full" : ""}`;
        return obtainNode(
          scopeStep(
            step,
            `notation:deploy:${encodeURIComponent(node.resourceId)}:${key}`,
            key,
          ),
          opts,
          resource!,
          earlier,
        );
      }
      case "early":
        return earlyNode(
          node.full ? scope(":full", "full") : own,
          opts,
          earlier,
        );
      case "refresh":
        return refreshNode(step, opts, node, resource!, earlier, cycle);
      case "repair":
        return repairNode(step, opts, node, resource!, earlier, cycle);
      case "apply":
        return applyNode(own, opts, earlier, "decide");
      case "full-decide":
        return fullDecideNode(
          scope(":full", "full"),
          opts,
          resource!,
          cycle!,
          earlier,
        );
      case "full":
        return applyNode(scope(":full", "full"), opts, earlier, "full-decide");
      case "del-for":
        return deleteForNode(
          scopeStep(
            step,
            `notation:deploy:${encodeURIComponent(node.replaced!)}:replace:dependents:${encodeURIComponent(node.resourceId)}`,
            `replace:${encodeURIComponent(node.replaced!)}`,
          ),
          opts,
          node,
          earlier,
          recordById.get(node.resourceId)!,
        );
    }
  };

  // Every node captures this map, which rule 4 of `step.dag` allows only for
  // chained nodes. It is safe here because each node sets only its own
  // entry, and only the final node reads it before the graph returns.
  const outcomes = new Map<string, ApplyOutcome>();
  // A repair, rotation or second pass around a cycle can change the result
  // after apply. Wait for the graph to settle for those resources.
  const later = new Set(
    graph.nodes
      .filter(({ kind }) =>
        ["full", "refresh", "repair", "obtain", "del-for"].includes(kind),
      )
      .map((node) => node.resourceId),
  );
  yield* step.dag(
    "notation:apply",
    (node) => {
      const handles = new Map<string, DagNode<ApplyOutcome>>();
      for (const graphNode of graph.nodes) {
        const deps = graphNode.after.map(({ id }) => handles.get(id)!);
        handles.set(
          graphNode.id,
          node(graphNode.id, deps, async function* (results: ApplyOutcome[]) {
            const outcome = yield* run(graphNode, results);
            outcomes.set(graphNode.id, outcome);
            const terminal =
              graphNode.kind === "apply" && !later.has(graphNode.resourceId);
            if (opts.reporter && (outcome.status === "failed" || terminal)) {
              yield* reportOutcome(
                step,
                opts.reporter,
                "apply",
                graphNode.resourceId,
                outcome,
                graphNode.id,
              );
            }
            return outcome;
          }),
        );
      }
      // Once `step.dag` has recorded its result, a replay can start no step
      // in it. This tells the replay not to rotate a credential again.
      if (!opts.dryRun) {
        node("finished", [...handles.values()], async function* () {
          if (changes) {
            yield* renewFailedConsumers(step, opts, graph, outcomes);
          }
          return yield* step.run("notation:apply:finished", async () => {
            await opts.state.recordApplied(
              opts.executionId,
              Object.fromEntries(opts.rotations),
            );
            return null;
          });
        });
      }
      // `step.dag` records its result, and the outcomes contain errors and
      // decisions, so they are passed back through `outcomes` instead.
      return [];
    },
    { concurrency: opts.concurrency ?? DEFAULT_CONCURRENCY },
  );
  const results = resourceOutcomes(graph, outcomes);
  if (opts.reporter) {
    for (const [id, result] of results) {
      if (!resourceById.has(id) && result.status === "done") continue;
      opts.reporter.record(id, result);
      if (later.has(id) && result.status === "done") {
        yield* reportOutcome(step, opts.reporter, "apply", id, result);
      }
    }
  }
  throwIfFailed(
    results,
    "deploy",
    "a resource that they need failed or was left as it is",
  );
}

/**
 * Runs `body` for each value that a delivery passed as `current`, in order,
 * and returns what the last one returned. A redelivery that rotated a
 * credential again passes another value. It first replays or finishes the
 * steps of the earlier values, and then runs `body` for the new one. An
 * earlier value's write can conflict, as the redelivery may have changed the
 * record since it was read. The new value's run reads the record again, so
 * that conflict is ignored.
 */
async function* eachRound<T extends DurableObject, R>(
  step: DurableStep,
  key: string,
  current: T,
  body: (value: T, tag: string) => AsyncGenerator<any, R, any>,
): AsyncGenerator<any, R, any> {
  for (let round = 0; ; round += 1) {
    const value = (yield* step.run(
      `${key}:round:${round}`,
      (): DurableObject => current,
    )) as T;
    const last = hash(value) === hash(current);
    try {
      const result = yield* body(value, hash(value));
      if (last) return result;
    } catch (error) {
      if (last || !(error instanceof VersionConflict)) throw error;
    }
  }
}

type Earlier = (ApplyGraphNode["after"][number] & {
  node: ApplyGraphNode;
  outcome: ApplyOutcome;
})[];

/**
 * The outcome of each resource: failed if a node of it failed, and blocked
 * if a node of it was blocked by another resource.
 */
function resourceOutcomes(
  graph: ApplyGraph,
  outcomes: ReadonlyMap<string, ApplyOutcome>,
): Map<string, NodeOutcome> {
  const failed = new Map<string, unknown>();
  const blocked = new Map<string, Set<string>>();
  for (const node of graph.nodes) {
    const outcome = outcomes.get(node.id);
    if (!outcome) continue;
    if (outcome.status === "failed" && !failed.has(node.resourceId)) {
      failed.set(node.resourceId, outcome.error);
    }
    // A blocked delete node or `obtain` node does not count as blocking its
    // resource. A blocked delete node leaves its record in place, because the
    // replace that needed the delete does not happen. A blocked `obtain`
    // node gets no value for its consumer, and the consumer's apply node
    // reports that.
    if (
      outcome.status === "blocked" &&
      node.kind !== "del-for" &&
      node.kind !== "obtain"
    ) {
      const after = outcome.after.filter((id) => id !== node.resourceId);
      if (after.length === 0) continue;
      if (!blocked.has(node.resourceId))
        blocked.set(node.resourceId, new Set());
      for (const id of after) blocked.get(node.resourceId)!.add(id);
    }
  }
  const result = new Map<string, NodeOutcome>();
  for (const node of graph.nodes) {
    const id = node.resourceId;
    if (result.has(id)) continue;
    if (failed.has(id)) {
      result.set(id, { status: "failed", error: failed.get(id) });
    } else if (blocked.has(id)) {
      result.set(id, { status: "blocked", after: [...blocked.get(id)!] });
    } else {
      result.set(id, { status: "done" });
    }
  }
  return result;
}

/** The resources of the earlier nodes that did not finish. */
function unfinished(earlier: Earlier): string[] {
  return [
    ...new Set(
      earlier
        .filter(({ outcome }) => outcome.status !== "done")
        .map(({ node }) => node.resourceId),
    ),
  ];
}

/**
 * The outcome of a node whose own earlier node did not finish: blocked by
 * the same resources, or by none when that node failed.
 */
function blockedLike(outcome: ApplyOutcome): ApplyOutcome {
  return {
    status: "blocked",
    after: outcome.status === "blocked" ? outcome.after : [],
  };
}

/**
 * The decide node of a resource. It is blocked when a dependency did not
 * finish, unless a replace in this deploy deleted the resource's record. The
 * resource is then created again against the records of its dependencies,
 * if each of them still has a full record. It is always blocked when a
 * record that it is held back for, by a `sequence` edge, did not finish.
 */
async function* decideNode(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  earlier: Earlier,
  options: {
    cycle?: DeployUnit;
    placeholder: boolean;
    cascade: StateNode[];
    recreated: ReadonlySet<string>;
    unorderable?: Error;
    placeholderUses?: readonly PlaceholderUse[];
  },
): AsyncGenerator<any, ApplyOutcome, any> {
  // The apply nodes of records that the resource is held back for. They are
  // not its dependencies, so it is not created again against them.
  const held = unfinished(earlier.filter(({ kind }) => kind === "sequence"));
  if (held.length > 0) return { status: "blocked", after: held };
  const dependencies = earlier.filter(({ kind }) => kind === "dependency");
  const failed = unfinished(dependencies);
  if (failed.length > 0) {
    // A resource that a replace deleted is created again against what its
    // dependencies left, if each still has a full record.
    const deletedHere = earlier.some(
      ({ node, outcome }) =>
        node.kind === "del-for" &&
        node.resourceId === resource.id &&
        outcome.status === "done" &&
        outcome.deleted,
    );
    if (!deletedHere) return { status: "blocked", after: failed };
    const { missing, outputs } = yield* step.run(
      "dependency-records",
      async () => {
        const ids = [
          ...new Set(dependencies.map(({ node }) => node.resourceId)),
        ];
        const missing: string[] = [];
        const outputs: Record<string, DurableObject> = {};
        for (const id of ids) {
          const record = await opts.state.get(id);
          if (
            !record ||
            isCreatingRecord(record) ||
            record.pendingUpdate ||
            record.needsRead ||
            record.pendingDelete
          ) {
            missing.push(id);
          } else if (failed.includes(id)) {
            outputs[id] = record.output;
          }
        }
        return { missing, outputs };
      },
    );
    if (missing.length > 0) return { status: "blocked", after: missing };
    // The decide node of a dependency that did not finish set no output, so
    // the params read the output in its record. The output that validate
    // loaded is older, and a redelivery replays validate without loading it.
    for (const [id, output] of Object.entries(outputs)) {
      setRecordedOutput(
        opts.resources.find((other) => other.id === id)!,
        output,
      );
    }
  }
  return yield* settle(async function* () {
    const decided = yield* decideResource(step, resource, opts, options);
    if (!deletesFirst(decided) || opts.dryRun) {
      return { status: "done", decided };
    }
    // Drift or a resolved output can force a replacement during apply. If an
    // older version decided this one, it can have deleted the cascade already.
    if (
      !options.recreated.has(resource.id) &&
      options.cascade.length &&
      decided.kind === "action" &&
      decided.session.guardsDeletes
    ) {
      const children = new Set(options.cascade.map(({ id }) => id));
      yield* checkReplacementSources(
        step.scope("replace:sources"),
        opts,
        opts.resources.filter((r) => children.has(r.id)),
        new Set([...options.recreated, resource.id, ...children]),
      );
    }
    if (!options.placeholderUses) return { status: "done", decided };
    const uses = yield* remainingUses(step, opts, options.placeholderUses);
    if (uses.length === 0) return { status: "done", decided };
    // A placeholder whose replace failed still uses the record, and can be
    // replaced on the next deploy.
    const users = new Set(uses.map(({ placeholder }) => placeholder));
    const unfinishedUsers = unfinished(
      earlier.filter(
        ({ node }) => node.kind === "apply" && users.has(node.resourceId),
      ),
    );
    if (unfinishedUsers.length > 0) {
      return { status: "blocked", after: unfinishedUsers };
    }
    const error = placeholderUseError(resource.id, uses);
    throw new Error(error.message, { cause: error });
  });
}

/**
 * Returns those of `uses` that the state records still have. Only the apply
 * node of a placeholder, which has run, removes a use before the deletes.
 * The read is a step, so that a redelivery gets the same answer after the
 * placeholder's full node has run.
 */
function remainingUses(
  step: DurableStepRunner,
  opts: DeployContext,
  uses: readonly PlaceholderUse[],
): AsyncGenerator<any, PlaceholderUse[], any> {
  return step.run("placeholder-uses", async () => {
    const resourceById = new Map(opts.resources.map((r) => [r.id, r]));
    const remaining: PlaceholderUse[] = [];
    for (const use of uses) {
      const record = await opts.state.get(use.placeholder);
      if (record && recordedEdges(record, resourceById).includes(use.deleted)) {
        remaining.push(use);
      }
    }
    return remaining;
  });
}

/**
 * The replace-delete node of a resource. It acts only when the decision
 * deletes the resource first, after the records that block that delete are
 * deleted, and it passes on the outcome of the decide node.
 */
async function* replaceDeleteNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decide = earlier.find(({ node }) => node.kind === "decide")!.outcome;
  if (decide.status !== "done") return blockedLike(decide);
  // The apply node checks the `obtain` nodes for any other decision, which
  // an `early` node of a batch can have applied already.
  if (!deletesFirst(decide.decided)) return decide;
  const notObtained = obtainBlocked(earlier);
  if (notObtained) return notObtained;
  const blockers = unfinished(
    earlier.filter(({ node }) => node.kind === "del-for"),
  );
  if (blockers.length > 0) return { status: "blocked", after: blockers };
  return yield* settle(async function* () {
    yield* replaceDelete(step, opts, decide.decided!);
    return decide;
  });
}

/**
 * The `apply` node of a resource, or the `full` node of a placeholder:
 * applies what its decide node, of kind `decideKind`, decided, with the
 * versions that the `obtain` nodes before it returned. In a batch, it only
 * passes on a decision that the `early` node applied.
 */
async function* applyNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
  decideKind: "decide" | "full-decide",
): AsyncGenerator<any, ApplyOutcome, any> {
  for (const { node, outcome } of earlier) {
    if (node.kind !== decideKind && node.kind !== "replace-delete") continue;
    if (outcome.status !== "done") return blockedLike(outcome);
  }
  const early = earlier.find(({ node }) => node.kind === "early")?.outcome;
  if (early && early.status !== "done") return blockedLike(early);
  if (early?.applied) return early;
  const notObtained = obtainBlocked(earlier);
  if (notObtained) return notObtained;
  const { decided } = earlier.find(({ node }) => node.kind === decideKind)!
    .outcome as Extract<ApplyOutcome, { status: "done" }>;
  // A dry run's full-decide node decides nothing for a placeholder that it
  // would create.
  if (!decided) return done;
  const versions: Record<string, string> = {};
  for (const { node, outcome } of earlier) {
    if (node.kind !== "obtain" || outcome.status !== "done") continue;
    Object.assign(versions, outcome.obtained?.versions);
  }
  return yield* settle(async function* () {
    yield* applyDecided(step, opts, withObtainedVersions(decided, versions));
    return { status: "done", decided } as const;
  });
}

/**
 * The outcome of a node whose `obtain` nodes did not all finish: blocked by
 * the producer whose `obtain` node failed, or by the consumers that blocked
 * a rotation. Undefined when they all finished.
 */
function obtainBlocked(earlier: Earlier): ApplyOutcome | undefined {
  for (const { node, outcome } of earlier) {
    if (node.kind !== "obtain" || outcome.status === "done") continue;
    return {
      status: "blocked",
      after: outcome.status === "failed" ? [node.resourceId] : outcome.after,
    };
  }
  return undefined;
}

/**
 * The `early` node of a turn in a batch. It applies the decision before the
 * batch's `obtain` nodes run, so that they rotate nothing if it fails, as
 * the consumer then keeps the value that a rotation would revoke. It leaves
 * two kinds of decisions to the turn's last node: one that receives a
 * credential from those `obtain` nodes, and one that deletes the resource
 * first.
 */
async function* earlyNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const start = earlier.find(({ node }) => isDecide(node))!.outcome;
  if (start.status !== "done") return blockedLike(start);
  const { decided } = start;
  // The `obtain` nodes before this one are those of producers outside the
  // batch, such as a source.
  const obtained = earlier
    .filter(({ node }) => node.kind === "obtain")
    .map(({ node }) => node.resourceId);
  const waits =
    decided?.kind === "action" &&
    (deletesFirst(decided) ||
      decided.received.some(
        ({ $credential }) => !obtained.includes($credential.resource),
      ));
  if (waits) return done;
  const outcome = yield* applyNode(
    step,
    opts,
    earlier,
    earlier.some(({ node }) => node.kind === "decide")
      ? "decide"
      : "full-decide",
  );
  return outcome.status === "done" ? { ...outcome, applied: true } : outcome;
}

const isDecide = (node: ApplyGraphNode) =>
  node.kind === "decide" || node.kind === "full-decide";

/**
 * The `obtain` node of a producer for one consumer, or for each consumer of
 * the producer in a batch: gets the value of each credential of the producer
 * that a consumer's operation receives and that deploy does not already have
 * in memory. It rotates nothing when an earlier consumer of the producer
 * failed or was blocked, because a rotation would revoke the value that that
 * consumer still uses. The same goes for a consumer of the batch whose
 * decide or early node did not finish. If a consumer needs a rotation, it is
 * then blocked. It also rotates nothing when an earlier consumer of another
 * producer of the turn failed or was blocked. That producer's `obtain` node
 * may not rotate, so a rotation here would leave this consumer blocked with
 * a revoked value.
 */
async function* obtainNode(
  step: DurableStepRunner,
  opts: DeployContext,
  producer: BaseResource,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decides = earlier.filter(({ node }) => isDecide(node));
  const batch = decides.length > 1;
  if (!batch && decides[0]!.outcome.status !== "done") {
    return blockedLike(decides[0]!.outcome);
  }
  // The apply and full nodes before this node are the last nodes of the
  // earlier consumers of every producer of the turn. The producer's own
  // earlier writes, such as its refresh nodes, do not stop a rotation.
  const failedBefore = unfinished(
    earlier.filter(
      ({ node }) =>
        node.kind === "apply" ||
        node.kind === "full" ||
        node.kind === "early" ||
        isDecide(node),
    ),
  );
  return yield* settle(async function* () {
    const mayRotate = failedBefore.length === 0;
    let rotated = false;
    for (const { outcome } of decides) {
      // A dry run's full-decide node decides nothing for a placeholder that
      // it would create.
      if (outcome.status !== "done" || outcome.decided?.kind !== "action") {
        continue;
      }
      const { resource, received } = outcome.decided;
      const rotates = yield* obtainCredentials(
        batch ? step.scope(`for:${encodeURIComponent(resource.id)}`) : step,
        opts,
        resource,
        received.filter(
          ({ $credential }) => $credential.resource === producer.id,
        ),
        mayRotate,
      );
      if (rotates && !mayRotate) {
        return { status: "blocked", after: failedBefore } as const;
      }
      rotated ||= rotates;
    }
    return {
      status: "done",
      obtained: { versions: getCredentialVersions(producer), rotated },
    } as const;
  });
}

/**
 * The `refresh` node of a consumer after a turn. It updates the consumer
 * when its record has an older version of a credential than the `obtain`
 * nodes of the turn returned, and sends the versions of every `obtain` node
 * that finished in the same update. After the consumer's own last turn
 * (`taken`), it reads the record even when nothing rotated, for an
 * operation that a redelivery replayed from the journal with an older
 * version. After a later turn, it acts only if one of the turn's `obtain`
 * nodes rotated. It does nothing in a dry run, or when the consumer's last
 * apply or full node did not finish.
 */
async function* refreshNode(
  step: DurableStep,
  opts: DeployContext,
  node: ApplyGraphNode,
  resource: BaseResource,
  earlier: Earlier,
  cycle: DeployUnit | undefined,
): AsyncGenerator<any, ApplyOutcome, any> {
  const own = earlier.find(
    ({ node: other }) =>
      (other.kind === "apply" || other.kind === "full") &&
      other.resourceId === node.resourceId,
  )!.outcome;
  if (own.status !== "done" || opts.dryRun) return done;
  // The `obtain` nodes of a turn see the same earlier failures, so when
  // one is blocked the others rotated nothing. One can still rotate while
  // another fails, as they run at once. A failed one rotated nothing
  // either, unless its producer has several credentials and it rotated one
  // before a later rotation failed. A failed node returns no versions, so
  // that case leaves the consumer with a revoked value until the next
  // deploy.
  const versions: Record<string, string> = {};
  let rotated = false;
  for (const { node: other, outcome } of earlier) {
    if (!node.obtains!.includes(other.id) || outcome.status !== "done") {
      continue;
    }
    Object.assign(versions, outcome.obtained?.versions);
    rotated ||= Boolean(outcome.obtained?.rotated);
  }
  if (!node.taken && !rotated) return done;
  const ids = [
    encodeURIComponent(node.consumer!),
    ...(node.full ? ["full"] : []),
  ];
  const name = `refresh:${ids.join(":")}`;
  const prefix = `notation:deploy:${encodeURIComponent(node.resourceId)}:${name}`;
  // The graph does not say which consumer of a batch needed the rotation,
  // so the cause names them all.
  const turns = node.batch ?? [node.consumer!];
  let changed = rotated;
  // The versions are in the keys, so that an `obtain` node that rotates
  // again in a later delivery refreshes the consumer again.
  return yield* eachRound(step, prefix, versions, (versions, tag) =>
    settle(async function* () {
      const refreshed = yield* refreshResource(
        scopeStep(step, `${prefix}:${tag}`, `${name}:${tag}`),
        opts,
        resource,
        {
          key: `${name}:${tag}`,
          versions,
          cycle,
          cause: { kind: "turns", turns },
        },
      );
      changed ||= refreshed;
      return changed ? { status: "done", changed: tag, turns } : done;
    }),
  );
}

/**
 * A failed consumer may still use a credential that the new code dropped.
 * Wait for every rotation, then check its record against the versions this
 * process holds. Loading a missing value could revoke another consumer's key.
 */
async function* renewFailedConsumers(
  step: DurableStep,
  opts: DeployContext,
  graph: ApplyGraph,
  outcomes: ReadonlyMap<string, ApplyOutcome>,
): AsyncGenerator<any, void, any> {
  // A failed late refresh has already applied the consumer. Updating it
  // again can force a new rotation and the same blocked replace on every retry.
  const failed = new Set<string>();
  for (const node of graph.nodes) {
    if (node.kind !== "apply" && node.kind !== "full") continue;
    if (outcomes.get(node.id)?.status !== "done") failed.add(node.resourceId);
  }
  if (!failed.size) return;
  const issued = Object.fromEntries(
    opts.resources
      .filter((producer) => !isCredentialSource(producer))
      .flatMap((producer) => Object.entries(getCredentialVersions(producer)))
      .filter(([, version]) => holdsCredential(version)),
  );
  yield* eachRound(
    step,
    "notation:renew",
    issued,
    async function* (versions, tag) {
      if (!Object.keys(versions).length) return;
      for (const resource of opts.resources) {
        if (!failed.has(resource.id)) continue;
        const key = `renew:${tag}`;
        const prefix = `notation:deploy:${encodeURIComponent(resource.id)}:${key}`;
        const scope = scopeStep(step, prefix, key);
        const result = yield* settle(() =>
          renewCredentials(scope, opts, resource, versions),
        );
        if (result) {
          const { error } = result;
          yield* durableEmitter(
            scope,
            opts.emit,
          )({
            level: "warn",
            event: "reconciler.credential.not-renewed",
            ...eventContext(resource.group),
            resourceId: resource.id,
            resourceType: resource.type,
            message: `still has a credential that this deploy replaced, so it may not work until a deploy succeeds. ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    },
  );
}

/** A short name for `value`, for a step key. */
const hash = (value: unknown) =>
  createHash("sha256")
    .update(sortedJson.encode(value))
    .digest("hex")
    .slice(0, 16);

/**
 * The `repair` node of a resource. When a `refresh` or `repair` node changed
 * a resource that it depends on, decides it again with the outputs as they
 * are now, and updates it when a param differs from its record. It does
 * nothing in a dry run, or when the resource has failed. When one of those
 * nodes failed, the outputs may be incomplete, so the resource keeps what it
 * has, and is reported as blocked if another of them changed something.
 */
async function* repairNode(
  step: DurableStep,
  opts: DeployContext,
  node: ApplyGraphNode,
  resource: BaseResource,
  earlier: Earlier,
  cycle: DeployUnit | undefined,
): AsyncGenerator<any, ApplyOutcome, any> {
  const failed = earlier.some(
    ({ node: other, outcome }) =>
      other.resourceId === node.resourceId &&
      other.kind !== "del-for" &&
      other.kind !== "obtain" &&
      outcome.status !== "done",
  );
  if (failed || opts.dryRun) return done;
  const read = earlier.filter(({ id }) => node.reads!.includes(id));
  const changes = read.flatMap(({ id, outcome }) =>
    outcome.status === "done" && outcome.changed ? [[id, outcome.changed]] : [],
  );
  if (changes.length === 0) return done;
  const blockers = unfinished(read);
  if (blockers.length > 0) return { status: "blocked", after: blockers };
  // As for a refresh: a later delivery that makes other changes repairs the
  // resource again.
  const prefix = `notation:deploy:${encodeURIComponent(node.resourceId)}:repair`;
  // The outcome of an earlier delivery's node may lack `turns`.
  const turns = [
    ...new Set(
      read.flatMap(({ outcome }) =>
        outcome.status === "done" && outcome.changed
          ? (outcome.turns ?? [])
          : [],
      ),
    ),
  ];
  return yield* eachRound(step, prefix, { changes, turns }, ({ turns }, tag) =>
    settle(async function* () {
      yield* refreshResource(
        scopeStep(step, `${prefix}:${tag}`, `repair:${tag}`),
        opts,
        resource,
        { key: `repair:${tag}`, cycle, cause: { kind: "turns", turns } },
      );
      // Set also when there was no change to make, as an earlier delivery may
      // have made it under another tag, and stopped before its dependents.
      return { status: "done", changed: tag, turns } as const;
    }),
  );
}

/**
 * The decide node of a placeholder's second phase: decides again with its
 * full params, once the other members of its cycle are applied. It decides
 * only an update, as the members already use the placeholder's outputs. A
 * dry run that created or replaced the placeholder in the first phase
 * decides nothing, as it created nothing to update.
 */
async function* fullDecideNode(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  cycle: DeployUnit,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const first = earlier.find(
    ({ node }) => node.kind === "apply" && node.resourceId === resource.id,
  )!.outcome;
  if (first.status !== "done") return blockedLike(first);
  const members = unfinished(
    earlier.filter(({ kind }) => kind === "dependency"),
  );
  if (members.length > 0) return { status: "blocked", after: members };
  const kept = first.decided?.kind === "kept" ? first.decided : undefined;
  if (opts.dryRun && !kept) return done;
  return yield* settle(async function* () {
    // Drift detection ran in the first phase. A first phase that kept the
    // placeholder returned before it applied a `--credential`, so this node
    // applies it. A `--replace` would not have kept it.
    const decided = yield* decideResource(
      step,
      resource,
      { ...opts, driftDetection: false },
      { cycle, driftRead: kept?.driftRead, repeat: !kept },
    );
    if (decided.kind === "action" && !keepsResource(decided.action.decision)) {
      throw recreateError(cycle, resource, decided);
    }
    return { status: "done", decided };
  });
}

/**
 * The error for a placeholder whose second phase would create or replace
 * it, after its first phase decided to keep it, or created it.
 */
function recreateError(
  cycle: DeployUnit,
  resource: BaseResource,
  decided: Extract<Decided, { kind: "action" }>,
): ResourceCycleError {
  const others = listIds(cycle.members.filter((member) => member !== resource));
  const { decision } = decided.action;
  if (decision === "replace" || decision === "drift-replace") {
    return new ResourceCycleError(
      `${resource.id} would be replaced when deploy updates it with its contributions from ${others}, after it decided not to replace it. A param of ${resource.id} that forces a replacement takes a value from another member of its cycle. Take the param from an output that stays the same, such as a name.`,
    );
  }
  return new ResourceCycleError(
    `${resource.id} would be created again when deploy updates it with its contributions from ${others}, as its record is gone. Deploy again to create ${resource.id}.`,
  );
}

/**
 * Deletes a record that blocks the delete of the replaced resource, when
 * the replaced resource's decision deletes it first.
 */
async function* deleteForNode(
  step: DurableStepRunner,
  opts: DeployContext,
  node: ApplyGraphNode,
  earlier: Earlier,
  record: StateNode,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decide = earlier.find(
    ({ node: other }) =>
      other.kind === "decide" && other.resourceId === node.replaced,
  )!.outcome;
  if (decide.status !== "done" || !deletesFirst(decide.decided)) return done;
  const blockers = unfinished(
    earlier.filter(
      ({ kind, node: other }) => kind === "sequence" && other.kind !== "decide",
    ),
  );
  if (blockers.length > 0) return { status: "blocked", after: blockers };
  return yield* settle(async function* () {
    const Resource = resolveRecordClass(
      workflowRegistry(opts),
      record,
    ) as ResourceClass<any, any, any>;
    if (node.retiredOnly) {
      yield* deleteRetiredOf(
        step,
        opts,
        opts.resources.find((resource) => resource.id === node.resourceId)!,
        Resource,
      );
      return done;
    }
    const instance = instantiateRecord(Resource, record);
    const deleted = yield* deleteResource(step, instance, opts, "deploy", {
      reason: "dependency-replaced",
      replacedDependency: node.replaced,
    });
    return { status: "done", deleted };
  });
}
