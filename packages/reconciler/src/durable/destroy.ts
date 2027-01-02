import type { StateNode } from "@notation/state";
import { keptElsewhere } from "../aws-target";
import { destruction } from "../destroy-plan";
import {
  ApprovedCopies,
  checkApproval,
  reviewedCopies,
  type ReviewSnapshot,
} from "../approval";
import { resolveRecordClass } from "../resource-registry";
import { recordHider } from "../sensitive";
import { heldAwsTarget, saveAwsTarget } from "./aws-target";
import { withDeploymentHold, upgradeResourceIds } from "./deployment-hold";
import { continueOldRun } from "./old-run";
import {
  deleteResource,
  deleteRetiredOf,
  instantiateRecord,
  warnUnregistered,
} from "./reconcile";
import { runDeleteGraph } from "./cleanup";
import { throwIfFailed } from "./graph";
import { scopeStep } from "./step";
import type { DurableWorkflowOptions } from "./types";
import type { DurableStep } from "./sdk";

/**
 * Durably destroys persisted resources, each after the resources that depend
 * on it:
 *
 * 1. Collect the edges of each record: the edges in code, the edges in its
 *    record, and the edges of its retired instances.
 * 2. Keep each record whose type has no class, with a warning, and every
 *    record that it depends on. A source's record needs no class.
 * 3. Make the base order: the orphans in the order of deploy's sweep, then
 *    the resources in code in the reverse of their deploy order. A cycle
 *    that deploy refuses does not stop destroy. See `orderDestroyUnits`.
 * 4. Order the deletes with `orderDeletes`, each before the records it
 *    depends on, with the base order to break ties.
 * 5. Run the deletes as a graph, each after the deletes of the records that
 *    depend on it, and the members of a cycle one at a time in the delete
 *    order. Each delete deletes the retired instances of its record, then
 *    the record.
 *
 * The edges of retired instances mean that a dependent that a stopped deploy
 * did not reach, and that still uses a retired instance, is deleted before
 * that instance.
 *
 * Where edges form a loop, as they do for every cycle, a record is deleted
 * after the records that block its delete by `blocksDeleteOf`, and an edge in
 * state counts for more than an edge in code. A record that a dependent
 * still refers to is deleted by its provider regardless. See
 * `ResourceDeletion`.
 *
 * State cannot tell which instance of a record a dependent uses, so a loop
 * of records can hide an order of instances. Within a loop of the edges
 * that state records, a refused delete does not stop the others, and a
 * refused retired instance does not stop the delete of its record's current
 * instance. Each destroy then deletes what no other resource uses, and a
 * later destroy finishes.
 *
 * A delete that fails blocks the deletes of the records it depends on. Every
 * other delete runs, and destroy then throws for every failure and every
 * blocked record.
 *
 * When the AWS records are in several places, destroy deletes only those at
 * the current target, and then throws with the places that are left.
 */
export async function* destroy(
  step: DurableStep,
  opts: DurableWorkflowOptions,
): AsyncGenerator<any, void, any> {
  opts = { ...opts, state: opts.state.hiding(recordHider(opts)) };
  yield* withDeploymentHold(step, opts, async function* (step) {
    const scope = scopeStep(step, "notation:orphans");
    // v0.40 recorded an array here.
    const listed: ReviewSnapshot | StateNode[] = yield* scope.run("list", () =>
      opts.state.reviewSnapshot(),
    );
    if (Array.isArray(listed)) {
      const continued = yield* continueOldRun(
        step,
        opts,
        "destroy",
        async function* (step, opts) {
          yield* deleteAll(step, opts, destruction(opts, listed));
        },
      );
      if (continued) return;
      throw new Error(
        "Another run changed the state of this destroy. This version has changed nothing. Run notation destroy again.",
      );
    }
    const snapshot = listed;
    const persisted = snapshot.records;
    const { save, keep: elsewhere } = yield* heldAwsTarget(
      step,
      opts,
      "destroy",
      persisted,
    );
    const planned = destruction(opts, persisted, elsewhere);
    const { plan, recordById, registry } = planned;
    const reviewed = reviewedCopies(
      "destroy",
      opts.state.deploymentId,
      opts.accounts,
      plan,
      snapshot,
      registry,
    );
    const checked = {
      ...opts,
      approvedCopies: new ApprovedCopies(checkApproval(opts, reviewed)),
    };
    yield* saveAwsTarget(step, opts, save);
    yield* upgradeResourceIds(step, opts);
    for (const id of Object.keys(elsewhere)) opts.reporter?.keep(id);
    yield* deleteAll(step, checked, planned);
    for (const [id, indexes] of Object.entries(elsewhere)) {
      if (!indexes.length) continue;
      const node = recordById.get(id)!;
      const Resource = resolveRecordClass(registry, node);
      if (!Resource) throw new Error(`No provider for ${node.type} of ${id}`);
      yield* deleteRetiredOf(
        scopeStep(step, `notation:retired:${encodeURIComponent(id)}`),
        checked,
        instantiateRecord(Resource, node),
        Resource,
        indexes,
      );
    }
    if (Object.keys(elsewhere).length) {
      throw keptElsewhere(
        opts.state.deploymentId,
        (await opts.state.values()).filter(({ id }) =>
          Object.hasOwn(elsewhere, id),
        ),
        await opts.state.awsTarget(),
      );
    }
  });
}

/** The deletes of `destruction`, and its warnings. */
async function* deleteAll(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  planned: ReturnType<typeof destruction>,
): AsyncGenerator<any, void, any> {
  const scope = scopeStep(step, "notation:orphans");
  const { graph, warnings, resourceById, recordById, registry } = planned;
  for (const { node, keptDependencies } of warnings) {
    yield* warnUnregistered(scope, opts, node, keptDependencies, "destroy");
  }

  const outcomes = yield* runDeleteGraph(
    step,
    opts,
    graph,
    async function* (id) {
      const resource = resourceById.get(id);
      if (resource) {
        yield* deleteResource(
          scopeStep(step, `notation:destroy:${encodeURIComponent(id)}`),
          resource,
          opts,
          "destroy",
        );
        return;
      }
      const node = recordById.get(id)!;
      yield* deleteResource(
        scope.scope(encodeURIComponent(id)),
        instantiateRecord(resolveRecordClass(registry, node)!, node),
        opts,
        "destroy",
      );
    },
  );
  throwIfFailed(
    outcomes,
    "destroy",
    "a resource that depends on them was not deleted",
  );
}
