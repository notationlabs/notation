/**
 * Deploy's apply graph, run as a `step.dag`. See `buildApplyGraph` for its
 * nodes and edges.
 */
import { createHash } from "node:crypto";
import {
  credentialNames,
  isCredentialSource,
  type BaseResource,
  type ResourceClass,
} from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";
import type { DagNode } from "@notation/durable";
import { sortedJson } from "@notation/utils";
import {
  buildApplyGraph,
  type ApplyGraph,
  type ApplyGraphNode,
  type CredentialConsumers,
} from "../apply-graph";
import { findCredentialConsumers, getCredentialVersions } from "../credentials";
import {
  ResourceCycleError,
  isCycle,
  listIds,
  orderDeployUnits,
  type DeployUnit,
} from "../cycles";
import { keepsResource } from "../plan";
import { resolveRecordClass, workflowRegistry } from "../resource-registry";
import { DEFAULT_CONCURRENCY } from "./cleanup";
import { mustPropagate, throwIfFailed, type NodeOutcome } from "./graph";
import {
  applyDecided,
  decideResource,
  deleteResource,
  deleteRetiredOf,
  deletesFirst,
  instantiateRecord,
  refreshResource,
  replaceDelete,
  withObtainedVersions,
  type Decided,
} from "./reconcile";
import { obtainCredentials } from "./credentials";
import { scopeStep, type DurableStepRunner } from "./step";
import type { DeployContext } from "./types";
import type { DurableStep } from "./sdk";

/**
 * What a node of the apply graph returns. `decided` is what the resource's
 * decide node decided, which its later nodes pass on. `deleted` is set by a
 * delete node that removed its record. `obtained` is set by an `obtain`
 * node: the versions of the producer's credentials that it left, by
 * `credentialKey`, and whether it rotated one.
 */
type ApplyOutcome =
  | {
      status: "done";
      decided?: Decided;
      deleted?: boolean;
      obtained?: { versions: Record<string, string>; rotated: boolean };
    }
  | { status: "failed"; error: unknown }
  /**
   * The node did not act. `after` names the resources whose nodes failed or
   * were blocked, and is empty when the node's own resource failed.
   */
  | { status: "blocked"; after: string[] };

const done: ApplyOutcome = { status: "done" };

/**
 * Creates, updates and replaces the resources in code, each as soon as the
 * resources it depends on are applied. A node whose operation fails does not
 * stop the others: the nodes that need it do not act, and every other node
 * runs. Throws for every failed and blocked resource together once the graph
 * has run.
 */
export async function* apply(
  step: DurableStep,
  opts: DeployContext,
): AsyncGenerator<any, void, any> {
  const units = orderDeployUnits(opts.resources);
  const registry = workflowRegistry(opts);
  // Only a class that blocks a delete needs records to be deleted first, and
  // listing state copies every record into the journal.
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
  });
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const resourceById = new Map(opts.resources.map((r) => [r.id, r]));
  const recordById = new Map(records.map((record) => [record.id, record]));
  const unitOf = new Map<BaseResource, DeployUnit>();
  for (const unit of units) {
    for (const member of unit.members) unitOf.set(member, unit);
  }
  // Made before the graph runs, as `instantiateRecord` must not run while
  // another node computes params. See `instantiateRecord`.
  const deleted = new Map<string, BaseResource>();
  for (const cascade of graph.cascades.values()) {
    for (const { id, retiredOnly } of cascade) {
      if (retiredOnly || deleted.has(id)) continue;
      const record = recordById.get(id)!;
      deleted.set(
        id,
        await instantiateRecord(resolveRecordClass(registry, record)!, record),
      );
    }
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
          cascade: (graph.cascades.get(node.resourceId) ?? [])
            .filter(({ retiredOnly }) => !retiredOnly)
            .map(({ id }) => recordById.get(id)!),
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
      case "refresh":
        return refreshNode(step, opts, node, resource!, earlier, cycle);
      case "apply":
        return applyNode(own, opts, earlier);
      case "full-decide":
        return fullDecideNode(
          scope(":full", "full"),
          opts,
          resource!,
          cycle!,
          earlier,
        );
      case "full":
        return fullNode(scope(":full", "full"), opts, earlier);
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
          deleted.get(node.resourceId),
          recordById.get(node.resourceId)!,
        );
    }
  };

  // Each node sets only its own entry, and the map is read only after
  // `step.dag` returns. See rule 4 of `step.dag`.
  const outcomes = new Map<string, ApplyOutcome>();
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
            return outcome;
          }),
        );
      }
      // The outcomes hold errors and decisions, so they are not returned
      // through `step.dag`'s result.
      return [];
    },
    { concurrency: opts.concurrency ?? DEFAULT_CONCURRENCY },
  );
  throwIfFailed(
    resourceOutcomes(graph, outcomes),
    "deploy",
    "a resource that they need failed or was left as it is",
  );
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
    // A delete node that was blocked leaves its record for a replace that
    // does not happen, and an `obtain` node that was blocked does not get a
    // value for a consumer, which its apply node reports.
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

/**
 * Runs a node's operation, and returns its failure as an outcome, unless
 * `mustPropagate` accepts the error.
 */
async function* settle(
  operation: AsyncGenerator<any, ApplyOutcome, any>,
): AsyncGenerator<any, ApplyOutcome, any> {
  try {
    return yield* operation;
  } catch (error) {
    if (mustPropagate(error)) throw error;
    return { status: "failed", error };
  }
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

async function* decideNode(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  earlier: Earlier,
  options: {
    cycle?: DeployUnit;
    placeholder: boolean;
    cascade: StateNode[];
  },
): AsyncGenerator<any, ApplyOutcome, any> {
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
    const missing = yield* step.run("dependency-records", async () => {
      const ids = [...new Set(dependencies.map(({ node }) => node.resourceId))];
      const missing: string[] = [];
      for (const id of ids) {
        const record = await opts.state.get(id);
        if (!record || isCreatingRecord(record)) missing.push(id);
      }
      return missing;
    });
    if (missing.length > 0) return { status: "blocked", after: missing };
  }
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      const decided = yield* decideResource(step, resource, opts, options);
      return { status: "done", decided };
    })(),
  );
}

async function* replaceDeleteNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decide = earlier.find(({ node }) => node.kind === "decide")!.outcome;
  if (decide.status !== "done") return blockedLike(decide);
  const notObtained = obtainBlocked(earlier);
  if (notObtained) return notObtained;
  if (!deletesFirst(decide.decided)) return decide;
  const blockers = unfinished(
    earlier.filter(({ node }) => node.kind === "del-for"),
  );
  if (blockers.length > 0) return { status: "blocked", after: blockers };
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      yield* replaceDelete(step, opts, decide.decided!);
      return decide;
    })(),
  );
}

async function* applyNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  for (const kind of ["decide", "replace-delete"]) {
    const outcome = earlier.find(({ node }) => node.kind === kind)!.outcome;
    if (outcome.status !== "done") return blockedLike(outcome);
  }
  const notObtained = obtainBlocked(earlier);
  if (notObtained) return notObtained;
  const { decided } = earlier.find(({ node }) => node.kind === "decide")!
    .outcome as Extract<ApplyOutcome, { status: "done" }>;
  const versions: Record<string, string> = {};
  for (const { node, outcome } of earlier) {
    if (node.kind !== "obtain" || outcome.status !== "done") continue;
    Object.assign(versions, outcome.obtained?.versions);
  }
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      yield* applyDecided(step, opts, withObtainedVersions(decided!, versions));
      return { status: "done", decided };
    })(),
  );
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
 * The `obtain` node of a producer for one consumer: gets the value of each
 * credential of the producer that the consumer's operation receives and that
 * deploy does not hold. It rotates nothing when an earlier consumer of the
 * producer failed or was blocked, as a rotation would revoke the value that
 * that consumer still uses, and the consumer is then blocked if it needs a
 * rotation.
 */
async function* obtainNode(
  step: DurableStepRunner,
  opts: DeployContext,
  producer: BaseResource,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decide = earlier.find(({ kind }) => kind === "sequence")!.outcome;
  if (decide.status !== "done") return blockedLike(decide);
  const { decided } = decide;
  // A dry run's full-decide node decides nothing for a placeholder that it
  // would create.
  if (!decided) return done;
  const failedBefore = unfinished(
    earlier.filter(({ kind }) => kind === "ordering"),
  );
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      const markers =
        decided?.kind === "action"
          ? decided.received.filter(
              ({ $credential }) => $credential.resource === producer.id,
            )
          : [];
      const result = yield* obtainCredentials(
        step,
        opts,
        decided.resource,
        markers,
        failedBefore.length > 0 ? "refuse" : "rotate",
      );
      if (result === "refused") {
        return { status: "blocked", after: failedBefore };
      }
      return {
        status: "done",
        obtained: {
          versions: getCredentialVersions(producer),
          rotated: result.rotated,
        },
      };
    })(),
  );
}

/**
 * A `refresh` node: updates a consumer whose record holds an older version
 * of a credential of the producer than the `obtain` node before it left. It
 * acts after the last `obtain` node that its consumer's own nodes waited
 * for, for an operation that a redelivery replayed with an older version,
 * and after a later `obtain` node that rotated.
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
    ({ kind, node: other }) =>
      kind === "sequence" && other.resourceId === node.resourceId,
  )!.outcome;
  const obtain = earlier.find(
    ({ kind, node: other }) => kind === "sequence" && other.kind === "obtain",
  )!.outcome;
  // A consumer that failed, or an `obtain` node that did not finish, is
  // reported by its own node.
  if (own.status !== "done" || obtain.status !== "done" || opts.dryRun) {
    return done;
  }
  const { versions, rotated } = obtain.obtained!;
  if (!node.taken && !rotated) return done;
  // The versions are in the keys, so that an `obtain` node that rotates
  // again in a later delivery refreshes the consumer again.
  const tag = createHash("sha256")
    .update(sortedJson.encode(versions))
    .digest("hex")
    .slice(0, 16);
  const ids = [
    ...[node.producer!, node.consumer!].map(encodeURIComponent),
    ...(node.full ? ["full"] : []),
  ];
  const scoped = scopeStep(
    step,
    `notation:deploy:${encodeURIComponent(node.resourceId)}:refresh:${ids.join(":")}:${tag}`,
    `refresh:${ids.join(":")}:${tag}`,
  );
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      yield* refreshResource(scoped, opts, resource, versions, { cycle });
      return done;
    })(),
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
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      // Drift detection ran in the first phase.
      const decided = yield* decideResource(
        step,
        resource,
        { ...opts, driftDetection: false },
        { cycle, driftRead: kept?.driftRead, repeat: true },
      );
      if (
        decided.kind === "action" &&
        !keepsResource(decided.action.decision)
      ) {
        throw recreateError(cycle, resource, decided);
      }
      return { status: "done", decided };
    })(),
  );
}

/**
 * The full node of a placeholder: updates it as its full-decide node
 * decided, with the versions that the `obtain` nodes of its producers left.
 */
async function* fullNode(
  step: DurableStepRunner,
  opts: DeployContext,
  earlier: Earlier,
): AsyncGenerator<any, ApplyOutcome, any> {
  const decide = earlier.find(
    ({ node }) => node.kind === "full-decide",
  )!.outcome;
  if (decide.status !== "done") return blockedLike(decide);
  const notObtained = obtainBlocked(earlier);
  if (notObtained) return notObtained;
  if (!decide.decided) return done;
  const versions: Record<string, string> = {};
  for (const { node, outcome } of earlier) {
    if (node.kind !== "obtain" || outcome.status !== "done") continue;
    Object.assign(versions, outcome.obtained?.versions);
  }
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      yield* applyDecided(
        step,
        opts,
        withObtainedVersions(decide.decided!, versions),
      );
      return done;
    })(),
  );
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
  instance: BaseResource | undefined,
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
  return yield* settle(
    (async function* (): AsyncGenerator<any, ApplyOutcome, any> {
      if (node.retiredOnly) {
        const Resource = resolveRecordClass(
          workflowRegistry(opts),
          record,
        ) as ResourceClass<any, any, any>;
        yield* deleteRetiredOf(
          step,
          opts,
          opts.resources.find((resource) => resource.id === node.resourceId)!,
          Resource,
        );
        return done;
      }
      const deleted = yield* deleteResource(step, instance!, opts, "deploy", {
        reason: "dependency-replaced",
        replacedDependency: node.replaced,
      });
      return { status: "done", deleted };
    })(),
  );
}

/**
 * The resources in code that take a credential of each resource in code.
 * Only a producer with a `rotate` operation can change a version that a
 * consumer has taken, so only its consumers are refreshed.
 */
function credentialConsumers(resources: BaseResource[]): CredentialConsumers[] {
  return resources.flatMap((producer) => {
    const consumers = findCredentialConsumers(producer, resources);
    if (consumers.length === 0) return [];
    return [
      {
        producer: producer.id,
        consumers: consumers.map(({ id }) => id),
        rotates:
          !isCredentialSource(producer) &&
          credentialNames(producer.schema).some((name) =>
            Boolean(producer.rotate?.[name]),
          ),
      },
    ];
  });
}
