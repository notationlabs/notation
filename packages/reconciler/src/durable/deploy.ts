import {
  credentialNames,
  findCredentialMarkers,
  isCredentialSource,
  type BaseResource,
} from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";
import {
  ApprovalRequiredError,
  ApprovedCopies,
  checkApproval,
  mayLoseData,
  reviewChanges,
} from "../approval";
import { checkAwsStage } from "../aws-target";
import { findCredentialConsumers } from "../credentials";
import { assertCycleDeployable, orderDeployUnits } from "../cycles";
import { assertDependenciesPresent } from "../dependency-graph";
import { sweepSteps, sweptRecords } from "../orphan-sweep";
import {
  assertOrphanDeleteAllowed,
  decideAction,
  getDependencyIds,
  keepsResource,
  type ResourceAction,
} from "../plan";
import type { ReplaceOrder } from "../events";
import { isRequestedOnly, replaceOrder } from "../physical-names";
import { loadUnit, planKnownParams } from "../planner";
import { recordHider } from "../sensitive";
import { prefetchSources, type PrefetchedValues } from "../prefetch";
import { readRecordedOutputs } from "../recorded-outputs";
import { assertOverrides, findReplaceOverride } from "../overrides";
import { forgetLostOutputs } from "../sensitive-outputs";
import { workflowRegistry, type ResourceRegistry } from "../resource-registry";
import {
  mintedCredentials,
  rotatesForWrite,
  throwIfUnobtainable,
  type UnobtainableCredential,
} from "../unobtainable-credential";
import { withDeploymentHold, upgradeResourceIds } from "./deployment-hold";
import { awsStage, heldAwsTarget, saveAwsTarget } from "./aws-target";
import { continueOldRun } from "./old-run";
import { cleanup } from "./cleanup";
import { apply, type PlannedChanges } from "./apply";
import { finishStateReads } from "./unfinished-read";
import type { DeployContext, DurableDeployOptions } from "./types";
import type { DurableStep } from "./sdk";

export async function* deploy(
  step: DurableStep,
  opts: DurableDeployOptions,
): AsyncGenerator<any, void, any> {
  assertDependenciesPresent(opts.resources);
  opts = { ...opts, state: opts.state.hiding(recordHider(opts)) };
  // A step, so that a redelivery does not run every resource's deriveParams
  // again.
  const validate = async () => {
    const records = await opts.state.values();
    await checkAwsStage(awsStage(opts, records), "deploy");
    // Check the ID and hash before a class can refuse the replacement.
    // A concurrent delete-first replacement can leave the ID absent here.
    checkOverrides(opts, records);
    return validateKnownParams(opts, records);
  };
  // Null when v0.40 validated the deploy.
  let changes: PlannedChanges | null = yield* step.run(
    "notation:validate",
    validate,
  );
  yield* withDeploymentHold(step, opts, async function* (step) {
    if (!changes) {
      const continued = yield* continueOldRun(
        step,
        opts,
        "deploy",
        async function* (step, opts) {
          yield* checkHeldOverrides(step, opts);
          yield* change(step, opts, null);
        },
      );
      if (continued) return;
      // v0.40 only waited for the hold, and another run upgraded the IDs.
      changes = yield* step.run("notation:validate:again", validate);
    }
    const { save } = yield* heldAwsTarget(step, opts, "deploy");
    yield* checkHeldOverrides(step, opts);
    const check =
      !opts.dryRun &&
      opts.approval !== "all" &&
      (opts.approval !== undefined || mayLoseData(opts));
    const approved = check
      ? yield* step.run("notation:approval", async () => {
          const review = await reviewChanges("deploy", {
            ...opts,
            deploymentId: opts.state.deploymentId,
            // Checked above, in the same hold.
            selection: { keep: {} },
          });
          return checkApproval(opts, review);
        })
      : [];
    yield* saveAwsTarget(step, opts, save);
    yield* upgradeResourceIds(step, opts);
    yield* change(
      step,
      { ...opts, approvedCopies: new ApprovedCopies(approved) },
      changes,
    );
  });
}

/** Everything after the checks, inside the deployment hold. */
async function* change(
  step: DurableStep,
  opts: DurableDeployOptions,
  changes: PlannedChanges | null,
): AsyncGenerator<any, void, any> {
  const finished = yield* finishStateReads(step, opts);
  // Read once, inside the hold, so that every `~state` ref reads the
  // records as they were at the start of the deploy, and a redelivery
  // reads the same ones.
  const recordedOutputs = yield* step.run("notation:recorded-outputs", () =>
    readRecordedOutputs(opts.resources, opts.state, finished),
  );
  // What `prefetch` returns is kept in memory only.
  let prefetching: Promise<PrefetchedValues> | undefined;
  // Keeps a rejection on purpose, because the deploy fails anyway.
  const getPrefetched = () =>
    (prefetching ??= prefetchSources({
      resources: opts.resources,
      recordedOutputs,
      point: "deploy",
      executionId: opts.executionId,
      app: opts.app,
      stage: opts.stage,
      emit: opts.emit,
    }));
  // A step, so that `prefetch` runs here in each delivery until it has
  // once succeeded. It comes after validation and inside the hold, so that
  // a validation or override error comes before any prompt, and a failed
  // source stops the deploy before it changes anything. A later delivery
  // replays this step, and calls `prefetch` only when a `read` or
  // `loadCredential` runs.
  yield* step.run("notation:prefetch", async () => {
    await getPrefetched();
    return null;
  });
  const deployOpts: DeployContext = {
    ...opts,
    recordedOutputs,
    getPrefetched,
    // Not a step: a replay must see what an earlier delivery finished.
    applied: await opts.state.appliedRotations(opts.executionId),
    rotations: new Map(),
  };
  // `apply` throws when a resource failed or was blocked, and the cleanup
  // then does not run. A dependent that a failed apply did not move keeps
  // the retired instance that it still uses.
  yield* apply(step, deployOpts, changes);
  yield* cleanup(step, deployOpts);
}

// Again inside the hold, so that a deploy that waited for another one
// checks the hashes against the records that the other one left.
async function* checkHeldOverrides(
  step: DurableStep,
  opts: DurableDeployOptions,
): AsyncGenerator<any, void, any> {
  if (!opts.overrides) return;
  yield* step.run("notation:overrides", async () => {
    checkOverrides(opts, await opts.state.values());
    return null;
  });
}

function checkOverrides(
  opts: DurableDeployOptions,
  records: StateNode[],
): void {
  if (!opts.overrides) return;
  assertOverrides(opts.overrides, {
    resources: opts.resources,
    records,
    deploymentId: opts.state.deploymentId,
    point: "deploy",
    staleReplacement:
      opts.approval && opts.approval !== "all"
        ? new ApprovalRequiredError(true)
        : undefined,
  });
}

/**
 * Checks every value deploy knows before it changes anything, as the planner
 * does, and runs each `rejectChange`, also for each orphan that the sweep
 * deletes. A value that comes from an output that does not exist yet is
 * checked later, just before the operation of the resource that holds it.
 *
 * A required output missing from the record of a resource with no `read` is
 * not checked here, on purpose. It is checked in `decideResource`, so a
 * deploy can fail there after it has deployed the resources before it. A
 * check here would need deploy's decision for the resource, which depends on
 * drift reads and on the outputs of dependencies that deploy creates again.
 * Neither is known yet, so the check would fail deploys that succeed. Plan
 * still checks before any change.
 *
 * Each cycle is checked as `assertCycleDeployable` describes.
 *
 * A credential without `rotate` that deploy needs and cannot get is checked
 * here as plan checks it, from the decisions without drift. As in plan, the
 * error lists every such credential.
 *
 * A param can be unknown here because the last create or update of a
 * dependency was not read back. Only this deploy can finish that read, so a
 * replace that depends only on such params is not refused here. The decide
 * node checks it again with the values that the read returns. A param can also
 * be unknown because it takes a sensitive output that this deploy changes, as
 * state has only a hash of the value from before.
 */
async function validateKnownParams(
  opts: DurableDeployOptions,
  stateNodes: StateNode[],
): Promise<PlannedChanges> {
  const records = new Map(stateNodes.map((node) => [node.id, node]));
  const state = { get: async (id: string) => records.get(id) };
  const recordedOutputs = await readRecordedOutputs(opts.resources, state);
  // The credentials that get a new value before deploy reaches the resources
  // that take them, by the ID of their resource.
  const renewed = new Map<string, readonly string[]>();
  // The resources that deploy creates, or creates again, as in plan. Their
  // outputs change, so a replace that takes one of them is not only possible.
  const recreated = new Map<string, "create" | ReplaceOrder>();
  const unobtainable: UnobtainableCredential[] = [];
  for (const unit of orderDeployUnits(opts.resources)) {
    const members = await loadUnit(unit, state);
    await assertCycleDeployable(unit, recordedOutputs);
    for (const resource of members) {
      const { stateNode, params } = await planKnownParams(
        resource,
        state,
        "deploy",
        recordedOutputs,
      );
      // A source is never replaced, so no change to it is checked.
      if (isCredentialSource(resource)) continue;
      const afterRecreated = getDependencyIds(resource).some((id) =>
        recreated.has(id),
      );
      const action: ResourceAction = decideAction({
        resource,
        stateNode,
        params,
        replaceOverride: findReplaceOverride(opts.overrides, resource.id),
        mayKeep: !afterRecreated,
      });
      const { decision } = action;
      const onlyPossible =
        !afterRecreated &&
        "replaceFields" in action &&
        !action.replaceFields.some(({ known }) => known);
      if (!keepsResource(decision) && !onlyPossible) {
        recreated.set(
          resource.id,
          action.decision === "replace"
            ? replaceOrder(resource, isRequestedOnly(action.replaceFields))
            : "create",
        );
        forgetLostOutputs(resource);
      }
      renewed.set(
        resource.id,
        stateNode && !isCreatingRecord(stateNode) && keepsResource(decision)
          ? await mintedCredentials({
              producer: resource,
              record: stateNode,
              consumers: findCredentialConsumers(resource, opts.resources).map(
                (consumer) => ({
                  resource: consumer,
                  record: records.get(consumer.id),
                }),
              ),
              recordedOutputs,
              overrides: opts.overrides,
              deploymentId: opts.state.deploymentId,
              unobtainable,
            })
          : credentialNames(resource.schema),
      );
      if (!keepsResource(decision)) {
        findCredentialsForCreate(
          opts,
          resource,
          params,
          records,
          renewed,
          // Deploy needs the value only if it creates the resource again.
          onlyPossible ? [] : unobtainable,
        );
      }
    }
  }
  throwIfUnobtainable(unobtainable, opts.overrides);
  const registry = workflowRegistry(opts);
  for (const stateNode of orphansDeployDeletes(
    stateNodes,
    new Set(opts.resources.map((resource) => resource.id)),
    registry,
  )) {
    assertOrphanDeleteAllowed(registry, stateNode);
  }
  return [...recreated];
}

/**
 * Adds to `unobtainable` each credential that `resource` takes, and that
 * deploy cannot get when it creates `resource` again. See
 * `rotatesForWrite`.
 */
function findCredentialsForCreate(
  opts: DurableDeployOptions,
  resource: BaseResource,
  params: Record<string, unknown>,
  records: ReadonlyMap<string, StateNode>,
  renewed: Map<string, readonly string[]>,
  unobtainable: UnobtainableCredential[],
): void {
  for (const { $credential } of findCredentialMarkers(params)) {
    const { resource: id, name } = $credential;
    const producer = opts.resources.find((candidate) => candidate.id === id);
    if (!producer || isCredentialSource(producer)) continue;
    // As in plan, a producer that comes later in a cycle is skipped.
    if (!renewed.has(id) || renewed.get(id)!.includes(name)) continue;
    const rotates = rotatesForWrite({
      operation: "create",
      consumer: resource,
      consumerRecord: records.get(resource.id),
      producer,
      name,
      record: records.get(id),
      overrides: opts.overrides,
      deploymentId: opts.state.deploymentId,
      unobtainable,
    });
    if (rotates) renewed.set(id, [...(renewed.get(id) ?? []), name]);
  }
}

/** The orphans that deploy's sweep deletes, in delete order. */
function orphansDeployDeletes(
  records: StateNode[],
  inCode: ReadonlySet<string>,
  registry: ResourceRegistry,
): StateNode[] {
  const { swept, edgesById } = sweptRecords(records, inCode);
  return sweepSteps(swept, registry, edgesById, new Set())
    .filter((step) => step.Resource && step.orphan)
    .map((step) => step.node);
}
