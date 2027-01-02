/**
 * Per-resource reconciliation: converging, deleting, and sweeping single
 * resources, each built on one read of the resource's persisted record and
 * writes conditional on that read.
 */
import {
  SchemaStructureError,
  assertRequiredOutputs,
  declareDetached,
  displayParams,
  fillPhysicalNames,
  findCredentialMarkers,
  forEachOutputRef,
  hideSensitive,
  isCredentialRef,
  isCredentialSource,
  isStateRef,
  lacksSensitiveValue,
  validateParams,
  type BaseCredentialSource,
  type BaseResource,
  type CredentialMarker,
  type DurableObject,
  type ResourceClass,
  type ResourceGroupId,
  type ResourceGroupRef,
  type ResourceDeletion,
  type ResourceType,
} from "@notation/resource";
import {
  VersionConflict,
  isCreatingRecord,
  type RetiredInstance,
  type StateNode,
} from "@notation/state";
import {
  listIds,
  placeholderReads,
  remainingDependencies,
  type DeployUnit,
} from "../cycles";
import { assertApproved, approveRetirement } from "../approval";
import { collectDependents } from "../dependency-graph";
import { createBlocksDelete } from "../delete-cascade";
import {
  eventContext,
  type EmitStep,
  type OperationLifecycleEvent,
} from "../events";
import {
  resolveRecordClass,
  resolveResourceClass,
  workflowRegistry,
  type ResourceRegistry,
} from "../resource-registry";
import { assertSameType } from "../resource-type";
import {
  applyDriftDetection,
  createResourceOperation,
  deleteResourceOperation,
  emitLifecycleEvent,
  readDriftOperation,
  readResourceOperation,
  toPersistedState,
  updateResourceOperation,
  type CreateResourceParams,
  type PersistStage,
  type PersistState,
  type PersistedResourceState,
  type RemoveState,
} from "../operations";
import {
  assertChangeAllowed,
  assertOrphanDeleteAllowed,
  decideAction,
  decideDriftAction,
  pendingLoss,
  retiredLoss,
  getDependencyIds,
  hasSameEdges,
  keepsResource,
  mayUpdateUnread,
  possibleEdges,
  recordedEdges,
  retiredEdges,
  updatableParams,
  withUndoneDrift,
  type DriftRead,
  type ResourceAction,
} from "../plan";
import { assertOutputsRecoverable } from "../planner";
import {
  assertNamesNotSupplied,
  generateNames,
  recordedNames,
  nameFields,
  isRequestedOnly,
  replaceOrder,
  unknownNames,
} from "../physical-names";
import {
  addCredentialMarkers,
  credentialKey,
  findCredentialConsumers,
  getChangedCredentials,
  getSentVersions,
  setRecordedOutput,
  withCredentialVersions,
  withRotatedFields,
} from "../credentials";
import { assertNoPassedCredential, findReplaceOverride } from "../overrides";
import { recordedUrls } from "../sensitive";
import {
  holdDeclaredValues,
  readParams,
  readPlanParams,
} from "../sensitive-outputs";
import { mintNeededCredentials, obtainCredentials } from "./credentials";
import { DeploymentHoldLostError } from "./deployment-hold";
import { finishRead } from "./unfinished-read";
import { reconcileSource } from "./source";
import { durableEmitter, scopeStep, type DurableStepRunner } from "./step";
import { toStateNode, recordForWrite, type ResourceSnapshot } from "./stores";
import type { DeployContext, DurableWorkflowOptions } from "./types";
import {
  InfrastructureError,
  WorkflowCancelledError,
  type DurableStep,
} from "./sdk";

/**
 * A read of a resource's persisted record, together with the writes that are
 * conditional on that exact read. `remove` exists only alongside a `node`:
 * a record that was never read cannot be removed safely.
 */
export type ResourceStateSession = {
  /**
   * False when a version up to 0.40 read the record, and this version
   * continues its execution. That version can have finished the delete that
   * follows, without the steps that guard a delete now. A step that runs late
   * would then act on a record that has moved on.
   */
  guardsDeletes: boolean;
  /** Set if the record still has sensitive values, which a write hides. */
  unhidden?: boolean;
} & (
  | { node: undefined; persist: PersistState; remove?: never }
  | { node: StateNode; persist: PersistState; remove: RemoveState }
);

type SnapshotRef = { current: ResourceSnapshot };

type RecordedSession = Extract<ResourceStateSession, { node: StateNode }>;

type SharedParams = Omit<CreateResourceParams, "persist"> & {
  /**
   * The params before the names are filled in, so that a replacement can
   * fill in its new names, also where a param refers to one.
   */
  unnamedParams: Record<string, unknown>;
  /** See `UpdateResourceParams.recordedParams`. */
  recordedParams?: Record<string, unknown>;
};

export type DecideOptions = {
  /** Leaves out the decision event when the decision is noop. */
  quietNoop?: boolean;
  /**
   * The cycle of the resource. Each output of one of its placeholders that
   * the params read is checked, as `placeholderReads` describes.
   */
  cycle?: DeployUnit;
  /**
   * Decides for the first node of a placeholder of `cycle`: the params leave
   * out the contributions that depend on a member of the cycle, and the
   * decision acts only to create or replace the placeholder. A placeholder
   * that has a record and exists is left as it is. The decision event is
   * marked as a placeholder.
   */
  placeholder?: boolean;
  /**
   * The caller's read of the remote. Deploy decides drift from it, and does
   * not read the resource again. A resource that the read found gone is
   * created again, whatever its params.
   */
  driftRead?: DriftRead;
  /**
   * The records that a delete-first replace of the resource deletes first,
   * because they block its delete. Each one's `rejectChange` is checked
   * before any of them is deleted.
   */
  cascade?: readonly StateNode[];
  /**
   * Set when no order deletes the records that block a delete-first replace
   * of the resource. Deciding such a replace fails with this error.
   */
  unorderable?: Error;
  /**
   * Set when deploy has acted on a decision of the resource before: in the
   * second node of a placeholder that the first node did not keep, or in a
   * refresh. A `--replace` and a `--credential` of the resource then do not
   * act again.
   */
  repeat?: boolean;
  /**
   * Set for a refresh or a repair: the version that the params take for
   * each credential, by `credentialKey`, in place of the version in the
   * producer's output. It is empty for a repair. Neither gets a new value
   * for the resource's own credentials.
   */
  pinned?: Record<string, string>;
};

/**
 * What a resource's decide node returns, for its other nodes:
 *
 * - `source`: a source, which its apply node reads.
 * - `kept`: the first node of a placeholder that has a record and exists,
 *   which is left as it is, with the drift read for its second node.
 * - `action`: what deploy does with the resource, with the record that it
 *   was decided against.
 */
export type Decided =
  | { kind: "source"; resource: BaseCredentialSource }
  | { kind: "kept"; resource: BaseResource; driftRead?: DriftRead }
  | {
      kind: "action";
      resource: BaseResource;
      session: ResourceStateSession;
      action: ResourceAction;
      shared: SharedParams;
      placeholder: boolean;
      /**
       * The credentials that the operation receives. The `obtain` nodes of
       * their producers make sure that deploy has their values in memory.
       */
      received: CredentialMarker[];
    };

/** The order of the replace that `action` decides. */
function actionOrder(resource: BaseResource, action: ResourceAction) {
  return replaceOrder(
    resource,
    "replaceFields" in action && isRequestedOnly(action.replaceFields),
  );
}

/**
 * Whether the decision replaces the resource by deleting it first. Only then
 * do the resource's replace-delete node, and the nodes that delete the
 * records that block it, act.
 */
export function deletesFirst(decided: Decided | undefined): boolean {
  return (
    decided?.kind === "action" &&
    Boolean(decided.session.node) &&
    (decided.action.decision === "replace" ||
      decided.action.decision === "drift-replace") &&
    actionOrder(decided.resource, decided.action) === "delete-first"
  );
}

/**
 * The decide node of a resource: loads the persisted record, decides, reads
 * the remote when the decision needs it, lists the credentials that the
 * resource receives, and announces the decision. `step` must already be
 * scoped to the resource.
 *
 * It changes no resource but its own, and only to record or rotate one of
 * its credentials before the resources that take it. The credentials that it
 * receives are obtained by the `obtain` nodes of their producers.
 */
export async function* decideResource(
  step: DurableStepRunner,
  resource: BaseResource,
  opts: DeployContext,
  options: DecideOptions = {},
): AsyncGenerator<any, Decided, any> {
  if (isCredentialSource(resource)) return { kind: "source", resource };
  const emit = durableEmitter(step, opts.emit);
  let session = yield* openStateSession(step, opts, resource);
  // Repeats the notation:validate check, because validate ran before the
  // hold and the record may have changed since.
  assertSameType(resource, session.node);
  const creating = isCreatingRecord(session.node);
  if (session.node && !creating) {
    // The outputs in a record that was not read back are incomplete. In a
    // refresh or a repair, other resources can read the outputs that the
    // resource has, so it keeps those until the read is finished.
    const unread = session.node.needsRead || session.node.pendingDelete;
    if (!unread || !options.pinned) {
      setRecordedOutput(resource, session.node.output);
    }
    if (unread) {
      const { node, driftRead } = yield* finishRead(
        step.scope("unfinished"),
        opts,
        resource,
        session as RecordedSession,
      );
      session = { ...session, node } as RecordedSession;
      if (driftRead.kind === "absent" || (opts.driftDetection ?? true)) {
        options = { ...options, driftRead };
      }
    }
  }
  const placeholder = Boolean(options.placeholder && options.cycle);
  const excluded = placeholder
    ? new Set<BaseResource>(options.cycle!.members)
    : undefined;

  // Resolved once and then carried: deriveParams is user code and need not be
  // deterministic, so an operation resolving them again could persist params
  // other than the ones the decision was taken against. The step also pins
  // the answer and the check of what the params read the same across a
  // replay.
  const reads = placeholderReads(options.cycle, resource);
  const configParams = yield* readParamsStep(
    step,
    resource,
    {
      excludeContributionsFrom: excluded,
      recordedOutputs: opts.recordedOutputs,
      onOutputRead: reads.listener,
    },
    reads.check,
  );
  const unnamedParams = options.pinned
    ? withCredentialVersions(configParams, options.pinned)
    : configParams;
  const names = nameFields(resource);
  assertNamesNotSupplied(resource, names, unnamedParams);
  // A name in the record wins over a new one, so that a resource that
  // exists, or that an earlier deploy started to create, is not renamed.
  const recorded = recordedNames(names, session.node);
  const params = fillNames(resource, unnamedParams, {
    ...(yield* generateNamesStep(
      step,
      opts,
      resource,
      names.filter(({ field }) => !(field in recorded)),
      unnamedParams,
    )),
    ...recorded,
  });
  // A placeholder's params leave out some contributions, so they can fail a
  // check that the full params pass.
  await validateParams(resource, params, "deploy", { partial: placeholder });
  // A placeholder's record leaves out the edges to the peers that its params
  // leave out, as those may not exist yet.
  const dependsOn = getDependencyIds(
    resource,
    excluded ? remainingDependencies(resource, excluded) : undefined,
  );

  // Each `--replace` replaces the resource once.
  const replaceOverride = options.repeat
    ? undefined
    : findReplaceOverride(opts.overrides, resource.id);
  // The params that an update compares credentials with: it receives the
  // value of each credential whose version they do not hold. Read before
  // `mintNeededCredentials`, which records the versions that it makes.
  const recordedParams = session.node && settledParams(session.node);
  let action = decideAction({
    resource,
    stateNode: session.node,
    params,
    replaceOverride,
    partial: placeholder,
  });

  // Its own scope: when the gate fires, the operation that follows the drift
  // read reads the remote again, and the two reads must not share step keys.
  const driftStep = step.scope("drift-read");
  const recentUpdates = session.node?.recentUpdates;
  if (placeholder && session.node && !creating) {
    // The members after the placeholder refer to it, so deploy must know
    // whether it still exists before it reaches them. A param that a
    // contribution sets never forces a replace, so the params without them
    // decide a replace as the full params would.
    const driftRead =
      options.driftRead ??
      ((opts.driftDetection ?? true) && resource.read
        ? yield* readDriftOperation(driftStep, {
            resource,
            resourceParams: session.node.params,
            persistedOutput: session.node.output,
            // No dryRun: a dry run suppresses mutations, not reads.
            emit: durableEmitter(driftStep, opts.emit),
            maxOperationAttempts: opts.maxOperationAttempts,
          })
        : undefined);
    if (driftRead?.kind === "absent") {
      action = { decision: "drift-recreate" };
    } else if (driftRead && action.decision !== "replace") {
      const drift = decideDriftAction({
        resource,
        params,
        driftRead,
        recentUpdates,
      });
      if (drift.decision === "drift-replace") action = drift;
    }
    if (keepsResource(action.decision)) {
      // The other members read the outputs before the second node of the
      // placeholder runs, which would otherwise read a missing one.
      if (findMissingOutputs(resource, session.node.output)) {
        assertOutputsRecoverable(resource, session.node);
        yield* recoverOutputs(step, opts, session as RecordedSession, {
          resource,
          resourceParams: session.node.params,
          dependsOn: session.node.dependsOn ?? dependsOn,
          maxOperationAttempts: opts.maxOperationAttempts,
        });
      }
      return { kind: "kept", resource, driftRead };
    }
  } else {
    const { driftRead } = options;
    if (
      action.decision === "update" &&
      session.node &&
      !creating &&
      resource.read &&
      // A later decision on a resource that this deploy already handled.
      !options.repeat &&
      !options.pinned &&
      (driftRead || (opts.driftDetection ?? true))
    ) {
      let read = driftRead;
      try {
        read ??= yield* readDriftOperation(driftStep, {
          resource,
          resourceParams: session.node.params,
          persistedOutput: session.node.output,
          emit: durableEmitter(driftStep, opts.emit),
          maxOperationAttempts: opts.maxOperationAttempts,
        });
      } catch (error) {
        if (!mayUpdateUnread(session.node)) throw error;
      }
      if (read) {
        action = withUndoneDrift(action, {
          resource,
          stateNode: session.node,
          params,
          driftRead: read,
        });
      }
    } else if (driftRead?.kind === "absent") {
      action = { decision: "drift-recreate" };
    } else if (driftRead) {
      if (action.decision === "noop") {
        action = decideDriftAction({
          resource,
          params,
          driftRead,
          recentUpdates,
        });
      }
    } else if (!replaceOverride) {
      action = yield* applyDriftDetection(driftStep, {
        action,
        driftDetection: opts.driftDetection,
        resource,
        resourceParams: params,
        persistedOutput: session.node?.output,
        recentUpdates,
        // No dryRun: a dry run suppresses mutations, not reads, and reading
        // is how a dry run reports drift at all.
        emit: durableEmitter(driftStep, opts.emit),
        maxOperationAttempts: opts.maxOperationAttempts,
      });
    }
  }

  if (
    action.decision === "drift-update" ||
    action.decision === "drift-replace"
  ) {
    yield* emit({
      level: "info",
      event: "reconciler.drift.detected",
      ...eventContext(resource.group),
      resourceId: resource.id,
      resourceType: resource.type,
      diff: displayParams(resource.schema, action.patch),
    });
  }

  if (!options.repeat && !keepsResource(action.decision)) {
    assertNoPassedCredential(opts.overrides, resource);
  }
  // A refresh skips this. It runs after the decide nodes of the resources
  // that take this resource's credentials, and this resource's decide node
  // already got new values for them.
  if (
    !options.pinned &&
    session.node &&
    !creating &&
    keepsResource(action.decision)
  ) {
    session = yield* mintNeededCredentials(
      step,
      opts,
      session,
      resource,
      Boolean(options.repeat),
    );
  }

  // An update receives the credentials whose version changed. Every other
  // operation receives all of them. A drift update compares with the read,
  // so that it receives the value of a credential that the remote lost, such
  // as a Worker secret deleted outside notation.
  const updates =
    action.decision === "update" || action.decision === "drift-update";
  const comparedParams =
    action.decision === "drift-update"
      ? { ...recordedParams, ...action.remote }
      : recordedParams;
  const received: CredentialMarker[] =
    opts.dryRun || action.decision === "noop"
      ? []
      : "patch" in action && updates
        ? getChangedCredentials(action.patch, comparedParams)
        : findCredentialMarkers(params);

  if (action.decision !== "noop" || !options.quietNoop) {
    yield* emitDecision(emit, resource, action, { placeholder });
  }

  // The check for a resource with no `read` runs here and not in
  // validateKnownParams, because only here is the decision known. See
  // validateKnownParams. It runs before the operation: an update would change
  // the remote resource and still leave the output missing, and a noop would
  // fail in recoverOutputs without the hint.
  if (action.decision === "noop" || action.decision === "update") {
    assertOutputsRecoverable(resource, session.node);
  }

  const decided: Decided = {
    kind: "action",
    resource,
    session,
    action,
    placeholder,
    received,
    shared: {
      executionId: opts.executionId,
      resource,
      unnamedParams,
      resourceParams: params,
      persistedOutput: creating ? undefined : session.node?.output,
      dependsOn,
      dryRun: opts.dryRun,
      emit,
      maxOperationAttempts: opts.maxOperationAttempts,
      prior: session.node,
      recordedParams: comparedParams,
      answer: opts.answer,
      outputsInUse: Boolean(options.pinned),
    },
  };
  if (
    session.node &&
    (action.decision === "replace" || action.decision === "drift-replace")
  ) {
    if (action.decision === "drift-replace") {
      assertChangeAllowed(
        resource.id,
        resource.rejectChange,
        session.node.params,
        params,
        { replace: true },
        undefined,
        resource.schema,
      );
    }
    await assertApproved(opts, session.node);
    if (deletesFirst(decided)) {
      for (const retired of session.node.retired ?? []) {
        await assertApproved(opts, session.node, { retired });
      }
    }
  }
  // Wrapped, as other nodes may have changed resources by now, unlike when
  // the graph refuses the whole deploy with the same class. The class alone
  // does not say that nothing changed: a placeholder's second phase and the
  // cycle check of the params step also throw it from a node.
  if (deletesFirst(decided) && options.unorderable) {
    throw new Error(options.unorderable.message, {
      cause: options.unorderable,
    });
  }
  if (deletesFirst(decided) && options.cascade?.length) {
    yield* assertCascadeAllowed(
      step.scope("replace:dependents"),
      opts,
      options.cascade,
      session.node!,
    );
  }
  return decided;
}

/**
 * The replace-delete node of a resource: when its decision replaces it by
 * deleting it first, deletes the retired instances that its record lists
 * and then the resource. The records that block the delete are already
 * deleted.
 */
export async function* replaceDelete(
  step: DurableStepRunner,
  opts: DeployContext,
  decided: Decided,
): AsyncGenerator<any, void, any> {
  if (decided.kind !== "action" || !deletesFirst(decided)) return;
  yield* deleteForReplace(
    step,
    opts,
    decided.session as RecordedSession,
    decided.shared,
  );
}

/**
 * The apply node of a resource: carries out its decision. For a delete-first
 * replace, the replace-delete node has already deleted the resource, and
 * this node only creates it again. With `late`, this node deletes the
 * resource itself before it creates it again. A refresh, a repair and a
 * takeover pass `late`, as they decide the replace after the replace-delete
 * node has run, and `late` says why for the errors of a replace that must
 * wait.
 */
export async function* applyDecided(
  step: DurableStepRunner,
  opts: DeployContext,
  decided: Decided,
  { late }: { late?: LateCause } = {},
): AsyncGenerator<any, void, any> {
  switch (decided.kind) {
    case "source":
      yield* reconcileSource(step, decided.resource, opts);
      return;
    case "kept":
      break;
    case "action":
      yield* applyAction(
        step,
        opts,
        decided.session,
        decided.action,
        decided.shared,
        { late },
      );
      break;
  }
}

/**
 * The decision with each credential that its operation receives set to the
 * version in `versions`, by `credentialKey`. That is the version that the
 * `obtain` node of its producer returned. A credential that the operation
 * does not receive keeps the version that the decision read from the record.
 * An update's patch also gains each field that takes a credential whose
 * version changed, as `withRotatedFields` describes.
 */
export function withObtainedVersions(
  decided: Decided,
  versions: Record<string, string>,
): Decided {
  if (decided.kind !== "action" || decided.received.length === 0) {
    return decided;
  }
  const pinned: Record<string, string> = {};
  for (const { $credential } of decided.received) {
    const key = credentialKey($credential);
    if (versions[key] !== undefined) pinned[key] = versions[key];
  }
  const pin = <T>(value: T) => withCredentialVersions(value, pinned);
  const { action, shared } = decided;
  const resourceParams = pin(shared.resourceParams);
  return {
    ...decided,
    action:
      "patch" in action
        ? {
            ...action,
            patch:
              action.decision === "update" || action.decision === "drift-update"
                ? withRotatedFields(
                    pin(action.patch),
                    resourceParams,
                    shared.recordedParams,
                    shared.resource,
                  )
                : pin(action.patch),
          }
        : action,
    received: pin(decided.received),
    shared: {
      ...shared,
      resourceParams,
      unnamedParams: pin(shared.unnamedParams),
    },
  };
}

/**
 * Decides a resource again after its apply node, and applies the decision.
 * Returns whether it changed the resource.
 *
 * With `versions`, the versions of producers' credentials by
 * `credentialKey`, it is a refresh. It does nothing unless the resource's
 * record has a different version of one of them. The other credentials that
 * the resource takes keep the versions in its record, as the refresh nodes
 * of their own producers change those. Without `versions`, it is a repair,
 * which takes every output as it is now.
 *
 * `step` must already be scoped to `key`, which names this refresh or
 * repair of the resource within the deploy.
 */
export async function* refreshResource(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  {
    key,
    versions,
    cycle,
    cause,
  }: {
    key: string;
    versions?: Record<string, string>;
    cycle?: DeployUnit;
    cause: LateCause;
  },
): AsyncGenerator<any, boolean, any> {
  let pinned: Record<string, string> = {};
  if (versions) {
    // Reads the record, not the params that the resource was applied with.
    // After a redelivery, the operation may have come from the journal with
    // an older version than the params have. Returns only the versions,
    // because the result is copied into the journal.
    const recorded = yield* step.run("recorded-versions", async () => {
      const record = await opts.state.get(resource.id);
      if (!record || isCreatingRecord(record)) return null;
      return getSentVersions(record.params);
    });
    if (recorded) {
      const newer = Object.entries(versions).filter(
        ([id, version]) =>
          recorded[id] !== undefined && recorded[id] !== version,
      );
      if (newer.length === 0) return false;
      pinned = { ...recorded, ...Object.fromEntries(newer) };
    }
    // Without a full record, an earlier delivery stopped in a replace that
    // a refresh or a repair decided, so this one finishes it.
  }
  const decided = yield* decideResource(
    step,
    resource,
    {
      ...opts,
      // The resource's own decide node read it for drift.
      driftDetection: false,
      // Tells the effects of a create apart from those of the apply node.
      executionId: `${opts.executionId}/${key}`,
    },
    { cycle, quietNoop: true, repeat: true, pinned },
  );
  if (decided.kind === "action") {
    const { decision } = decided.action;
    if (decision === "noop") return false;
    if (decision === "replace") {
      assertLateReplaceAllowed(opts, resource, cycle, decided.action, cause);
    }
    if (
      yield* obtainCredentials(step, opts, resource, decided.received, false)
    ) {
      throw new Error(
        lateChangeError(resource, decided.action, cause, {
          refusal: `${decision === "update" ? "the update" : "the replacement"} needs a credential whose value deploy does not have in memory. Deploy can't rotate the credential now, as that would revoke the value that the resources it applied before ${resource.id} use`,
          remedy: `obtains the credential before it applies ${resource.id}`,
        }),
      );
    }
  }
  // A delete-first replace runs here only when no record blocks the
  // delete. See `assertNoBlockingDependents`.
  yield* applyDecided(step, opts, decided, { late: cause });
  return true;
}

/**
 * Gives a resource that this deploy did not finish the credentials in
 * `versions`, by `credentialKey`, as a rotation revoked the values that it
 * has. Everything else stays as its record says, because deploy did not get
 * as far as the new code.
 *
 * `step` must already be scoped to this update of the resource.
 */
export async function* renewCredentials(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  versions: Record<string, string>,
): AsyncGenerator<any, void, any> {
  const session = yield* openStateSession(step, opts, resource);
  const { node, persist } = session;
  if (!node || node.type !== resource.type || isCreatingRecord(node)) return;
  const params = withCredentialVersions(node.params, versions);
  if (!getChangedCredentials(params, node.params).length) return;
  if (node.needsRead || node.pendingDelete) {
    throw new Error("The last read or delete has no confirmed outcome.");
  }
  // Only the credential changes belong in this patch. Keep any other
  // unfinished fields for the next deploy.
  const { pendingUpdate, ...recorded } = node;
  setRecordedOutput(resource, node.output);
  const hidden = yield* step.run("hidden-params", () =>
    getHiddenParams(resource, opts),
  );
  const resourceParams = { ...params, ...hidden };
  if (lacksSensitiveValue(resourceParams)) {
    await holdDeclaredValues(resource, {
      recordedOutputs: opts.recordedOutputs,
    });
  }
  if (lacksSensitiveValue(resourceParams)) {
    throw new Error(
      "A sensitive param changed in the code, and state has only a hash of the value that the resource has.",
    );
  }
  await validateParams(resource, resourceParams, "deploy");
  const action = decideAction({
    resource,
    stateNode: recorded,
    params: resourceParams,
  });
  if (action.decision !== "update") {
    throw new Error("The credential cannot be changed in place.");
  }
  const fields = Object.keys(action.patch);
  const remaining = pendingUpdate?.fields.filter(
    (field) => !fields.includes(field),
  );
  const recordedParams = settledParams(node);
  const received = getChangedCredentials(params, recordedParams);
  if (yield* obtainCredentials(step, opts, resource, received, false)) {
    throw new Error(
      `Updating ${resource.id} needs a credential value that this deploy does not have. A rotation now would revoke the value that other resources use.`,
    );
  }
  const dependsOn = node.dependsOn ?? getDependencyIds(resource);
  yield* markUpdating(
    opts,
    session as RecordedSession,
    resourceParams,
    dependsOn,
    fields,
  );
  yield* updateResourceOperation(step, {
    resource,
    resourceParams,
    patch: action.patch,
    recordedParams,
    hasLateOutput: node.hasLateOutput,
    persistedOutput: node.output,
    config: withCredentialVersions(node.config, versions),
    dependsOn,
    emit: durableEmitter(step, opts.emit),
    maxOperationAttempts: opts.maxOperationAttempts,
    // This update settles only the fields that it sends.
    persist: (next, stage) =>
      persist(
        next && {
          ...next,
          group: (node.group ?? null) as ResourceGroupRef | null,
          ...(pendingUpdate &&
            remaining?.length && {
              pendingUpdate: { ...pendingUpdate, fields: remaining },
            }),
        },
        stage,
      ),
  });
}

/** The params that state leaves out, such as the path to a Worker's code. */
async function getHiddenParams(
  resource: BaseResource,
  opts: DeployContext,
): Promise<DurableObject> {
  const names = Object.entries(resource.schema)
    .filter(([, item]) => item.propertyType === "param" && item.hidden)
    .map(([name]) => name);
  if (names.length === 0) return {};
  const params: Record<string, unknown> = await readParams(resource, {
    recordedOutputs: opts.recordedOutputs,
  });
  return Object.fromEntries(
    names
      .filter((name) => params[name] !== undefined)
      .map((name) => [name, params[name]]),
  ) as DurableObject;
}

/**
 * Throws when a refresh or a repair must not replace `resource`, as
 * resources that deploy has already applied would go on using what the
 * replace deletes. The next deploy replaces it in its decide node, before
 * those resources.
 */
function assertLateReplaceAllowed(
  opts: DeployContext,
  resource: BaseResource,
  cycle: DeployUnit | undefined,
  action: ResourceAction,
  cause: LateCause,
): void {
  const dependents = opts.resources.filter((other) =>
    other.getDependencies().includes(resource),
  );
  const consumers = findCredentialConsumers(resource, opts.resources);
  let reason: { refusal: string; remedy: string } | undefined;
  if (cycle?.placeholders.includes(resource)) {
    reason = {
      refusal: "the other resources in its cycle already use it",
      remedy: "replaces it before the other resources in its cycle use it",
    };
  } else if (consumers.length > 0) {
    reason = {
      refusal: `${listIds(consumers)} already took its credentials`,
      remedy: `replaces it before ${listIds(consumers)} ${consumers.length === 1 ? "takes" : "take"} its credentials`,
    };
  } else if (
    resource.deleteTakesDependents &&
    actionOrder(resource, action) === "delete-first" &&
    dependents.length > 0
  ) {
    reason = {
      refusal: `its delete would take ${listIds(dependents)} with it`,
      remedy: `replaces it before it applies ${listIds(dependents)}`,
    };
  }
  if (!reason) return;
  throw new Error(lateChangeError(resource, action, cause, reason));
}

async function* emitDecision(
  emit: EmitStep,
  resource: BaseResource,
  action: ResourceAction,
  { placeholder = false } = {},
): AsyncGenerator<any, void, any> {
  yield* emit({
    level: "info",
    event: "reconciler.deploy.decision",
    ...eventContext(resource.group),
    resourceId: resource.id,
    resourceType: resource.type,
    decision: action.decision,
    ...(action.ignoredDrift ? { ignoredDrift: action.ignoredDrift } : {}),
    ...("replaceFields" in action
      ? {
          replaceFields: action.replaceFields,
          replaceOrder: actionOrder(resource, action),
        }
      : {}),
    ...(placeholder ? { placeholder: true as const } : {}),
  });
}

/**
 * Carries out a decision against the record that `session` read.
 */
async function* applyAction(
  step: DurableStepRunner,
  opts: DeployContext,
  session: ResourceStateSession,
  action: ResourceAction,
  shared: SharedParams,
  /** See `applyDecided`. */
  { late }: { late?: LateCause },
): AsyncGenerator<any, void, any> {
  const { resource, dependsOn } = shared;
  switch (action.decision) {
    case "create":
    case "drift-recreate": {
      const { tookOver } = yield* createResourceOperation(step, {
        ...shared,
        persist: session.persist,
      });
      if (tookOver) yield* reconcileTakenOver(step, opts, shared);
      return;
    }
    case "update":
    case "drift-update":
      // Written before the call, as a later deploy or destroy, perhaps of
      // other code, must know what this update may have changed if its
      // outcome is never recorded. The dependencies alone do not show it: a
      // resource can depend on two others in both versions of the code, and
      // an update can point it from one to the other.
      if (!opts.dryRun && session.node) {
        yield* markUpdating(
          opts,
          session as RecordedSession,
          shared.resourceParams,
          dependsOn,
          Object.keys(action.patch),
        );
      }
      yield* updateResourceOperation(step, {
        ...shared,
        patch: action.patch,
        recordedParams: shared.recordedParams ?? session.node?.params ?? {},
        hasLateOutput: session.node?.hasLateOutput,
        ...(action.decision === "drift-update"
          ? { observedOutput: action.observed }
          : {}),
        persist: session.persist,
      });
      return;
    case "replace":
    case "drift-replace":
      if (!session.node) {
        throw new Error(
          `Cannot replace ${resource.id}: it has no state record`,
        );
      }
      if (actionOrder(resource, action) === "create-first") {
        yield* replaceCreateFirst(step, opts, session, shared);
        return;
      }
      if (late) {
        yield* assertNoBlockingDependents(step, opts, resource, action, late);
        yield* deleteForReplace(step, opts, session, shared);
      }
      yield* createAfterDelete(step, opts, session, shared);
      return;
    case "noop":
      if (!session.node) return;
      if (findMissingOutputs(resource, session.node.output)) {
        yield* recoverOutputs(step, opts, session, shared);
        return;
      }
      const recorded = toPersistedState(session.node, dependsOn);
      if (
        !opts.dryRun &&
        (session.unhidden ||
          !hasSameEdges(session.node, dependsOn) ||
          recorded.provider !== resource.provider ||
          JSON.stringify(recorded.urls ?? []) !==
            JSON.stringify(urlsFor(resource, recorded)) ||
          !sameGroup(recorded.group, resource.group))
      ) {
        yield* rewriteRecord(session, resource, dependsOn);
      }
      return;
  }
}

/**
 * The recorded params without the fields of an update that has no recorded
 * outcome. That update may have sent any version of the credentials in its
 * fields, so the update that follows it receives their values again.
 */
function settledParams(node: StateNode): Record<string, unknown> {
  const unsure = new Set(node.pendingUpdate?.fields);
  return Object.fromEntries(
    Object.entries(node.params).filter(([name]) => !unsure.has(name)),
  );
}

/** Records what an update may change, together with earlier such updates. */
async function* markUpdating(
  opts: DeployContext,
  session: RecordedSession,
  params: Record<string, unknown>,
  dependsOn: string[],
  fields: string[],
): AsyncGenerator<any, void, any> {
  const prior = session.node;
  const Resource = resolveRecordClass(workflowRegistry(opts), prior);
  yield* session.persist(
    {
      ...toPersistedState(prior, prior.dependsOn ?? []),
      pendingUpdate: {
        dependsOn: [
          ...new Set([...(prior.pendingUpdate?.dependsOn ?? []), ...dependsOn]),
        ].sort(),
        fields: [
          ...new Set([...(prior.pendingUpdate?.fields ?? []), ...fields]),
        ],
        ...pendingLoss(Resource, prior, params),
      },
    },
    "updating",
  );
}

/**
 * Computes the params of a resource in a step, which records a marker in
 * place of each sensitive value.
 */
export async function* readParamsStep(
  step: DurableStepRunner,
  resource: BaseResource,
  options: Parameters<typeof readParams>[1],
  check?: () => void,
): AsyncGenerator<any, DurableObject, any> {
  const recorded = yield* step.run("params", async () => {
    const params = await readParams(resource, options);
    check?.();
    return params;
  });
  // A step that an older version recorded has the values.
  const params = hideSensitive(resource, recorded);
  // A redelivery replays the markers without the values behind them.
  if (lacksSensitiveValue(params)) await holdDeclaredValues(resource, options);
  return params;
}

/** Fills in the names, also those inside a sensitive value. */
function fillNames(
  resource: BaseResource,
  params: Record<string, unknown>,
  names: Record<string, unknown>,
): Record<string, unknown> {
  return hideSensitive(resource, fillPhysicalNames(params, names));
}

/**
 * Generates a name for each of `fields`, in a step, so that a replay of the
 * execution gets the same names.
 */
async function* generateNamesStep(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  fields: ReturnType<typeof nameFields>,
  params: Record<string, unknown>,
): AsyncGenerator<any, Record<string, string>, any> {
  if (fields.length === 0) return {};
  return yield* step.run("physical-names", async () =>
    generateNames(
      resource,
      fields,
      { app: opts.app, stage: opts.stage },
      params,
    ),
  );
}

/**
 * Compares a resource that create took over with the desired params, and
 * updates, replaces or keeps it, as for any recorded resource. Its record
 * was just written from a read, so drift detection is skipped. The record
 * is read again, because the session of the create does not hold what the
 * takeover wrote.
 */
async function* reconcileTakenOver(
  parent: DurableStepRunner,
  opts: DeployContext,
  shared: SharedParams,
): AsyncGenerator<any, void, any> {
  // The state key keeps the writes that follow a takeover apart from the
  // writes of the create that took the resource over. It nests, because a
  // replace that follows a takeover can end in another takeover. It must
  // not equal a persist stage, which sits at the same place in the key.
  const step = parent.scope(
    "taken-over",
    [parent.stateKey, "after-takeover"].filter(Boolean).join(":"),
  );
  const { resource, resourceParams } = shared;
  const takenOver = yield* openStateSession(step, opts, resource);
  const action = decideAction({
    resource,
    stateNode: takenOver.node,
    params: resourceParams,
  });
  const emit = durableEmitter(step, opts.emit);
  yield* emitDecision(emit, resource, action);
  // A delete-first replace runs here only when no record blocks the delete,
  // as the records that do are deleted only by the apply graph.
  yield* applyAction(
    step,
    opts,
    takenOver,
    action,
    {
      ...shared,
      // Names the effects of a create that replaces the resource apart from
      // those of the create that took it over. It is built from the ID of
      // that create, so that it differs at each level of nesting.
      executionId: `${shared.executionId}/taken-over`,
      emit,
      persistedOutput: takenOver.node?.output,
      prior: takenOver.node,
      recordedParams: takenOver.node?.params,
    },
    { late: { kind: "takeover" } },
  );
}

function findMissingOutputs(
  resource: BaseResource,
  output: Record<string, unknown>,
): SchemaStructureError | undefined {
  try {
    assertRequiredOutputs(resource, output);
  } catch (error) {
    if (SchemaStructureError.is(error)) return error;
    throw error;
  }
  return undefined;
}

/**
 * Handles a record that lacks a required output. Create and update write the
 * record before they fail on a missing output, so a later deploy can decide
 * noop for it, and its dependents would read the output as undefined. The
 * resource is read again, and the record is written with what the read
 * returns. The deploy fails while an output is still missing. A resource with
 * no `read` fails before it gets here.
 */
async function* recoverOutputs(
  step: DurableStepRunner,
  opts: DeployContext,
  session: Extract<ResourceStateSession, { node: StateNode }>,
  shared: Pick<
    SharedParams,
    "resource" | "resourceParams" | "dependsOn" | "maxOperationAttempts"
  >,
): AsyncGenerator<any, void, any> {
  const { resource } = shared;
  const readStep = step.scope("output-read");
  const readResult = yield* readResourceOperation(readStep, {
    resource,
    resourceParams: shared.resourceParams,
    persistedOutput: session.node.output,
    // No dryRun, as for the drift read.
    emit: durableEmitter(readStep, opts.emit),
    maxOperationAttempts: shared.maxOperationAttempts,
  });
  const output = addCredentialMarkers(resource, {
    ...session.node.output,
    ...readResult,
  });

  const missing = findMissingOutputs(resource, output);
  if (!opts.dryRun) {
    yield* session.persist({
      ...toPersistedState(session.node, shared.dependsOn),
      ...declaredFields(resource),
      output: resource.toState(output),
    });
  }
  if (missing) throw missing;
  resource.setOutput(output);
}

/**
 * Updates `dependsOn`, `provider` and `group` in the record, and hides the
 * sensitive values in a record from before state did so, without calling the
 * resource's update operation.
 */
async function* rewriteRecord(
  session: Extract<ResourceStateSession, { node: StateNode }>,
  resource: BaseResource,
  dependsOn: string[],
): AsyncGenerator<any, void, any> {
  yield* session.persist({
    ...toPersistedState(session.node, dependsOn),
    ...declaredFields(resource),
  });
}

/**
 * The fields of a record that a deploy takes from the resource as the infra
 * declares it, and writes even when the resource itself is not changed.
 */
function declaredFields(resource: BaseResource) {
  return { provider: resource.provider, group: resource.group };
}

/**
 * Whether two refs name the same group with the same ancestry. A recorded
 * ref with no `parents` differs from every ref, so the next deploy writes
 * them.
 */
export function sameGroup(
  a: ResourceGroupRef | null,
  b: ResourceGroupRef | null,
): boolean {
  if (a === null || b === null) return a === b;
  const sameId = (x: ResourceGroupId, y: ResourceGroupId) =>
    x.type === y.type && x.id === y.id;
  return (
    sameId(a, b) &&
    Array.isArray(a.parents) &&
    Array.isArray(b.parents) &&
    a.parents.length === b.parents.length &&
    a.parents.every((parent, i) => sameId(parent, b.parents[i]!))
  );
}

/**
 * Replaces the resource without deleting it first:
 *
 * 1. Generate new physical names.
 * 2. Write the "creating" record, which adds the replaced resource to the
 *    record's retired instances in the same write.
 * 3. Create the replacement.
 *
 * No dependent is deleted. The cleanup at the end of the deploy deletes the
 * replaced resource.
 *
 * A failed create writes back the record of the replaced resource. A create
 * with an unknown outcome keeps the "creating" record, so the replaced
 * resource stays retired.
 *
 * Contributions that refer to the resource's own outputs take the outputs of
 * the replaced resource. In a cycle, the full node of the placeholder then
 * updates the replacement with its own outputs.
 */
async function* replaceCreateFirst(
  step: DurableStepRunner,
  opts: DeployContext,
  session: Extract<ResourceStateSession, { node: StateNode }>,
  shared: SharedParams,
): AsyncGenerator<any, void, any> {
  const createStep = step.scope("replace:create");
  const emit = durableEmitter(createStep, opts.emit);
  const names = yield* generateNamesStep(
    createStep,
    opts,
    shared.resource,
    nameFields(shared.resource),
    shared.unnamedParams,
  );
  const created = {
    ...shared,
    resourceParams: fillNames(shared.resource, shared.unnamedParams, names),
  };
  const retired = retiredInstance(
    session.node,
    shared.dependsOn,
    // A step, so that each write of the create, also after a replay,
    // lists the instance with the same time.
    yield* createStep.run("retired-at", async () => new Date().toISOString()),
  );
  await approveRetirement(opts, session.node, retired);
  const { tookOver } = yield* createResourceOperation(createStep, {
    ...created,
    emit,
    // The persisted output describes the resource that is replaced.
    persistedOutput: undefined,
    prior: session.node,
    retired: [...(session.node.retired ?? []), retired],
    persist: session.persist,
  });
  if (opts.dryRun) {
    // Reports the delete that the cleanup makes at the end of the deploy.
    yield* emitLifecycleEvent(
      { resource: shared.resource, emit },
      "delete",
      "dry-run",
      { reason: "retired" },
    );
  }
  if (tookOver) yield* reconcileTakenOver(createStep, opts, created);
}

function retiredInstance(
  node: StateNode,
  dependsOn: string[],
  retiredAt: string,
): RetiredInstance {
  return {
    config: node.config,
    params: node.params,
    output: node.output,
    // A record written before edges were recorded takes the edges in code.
    dependsOn: node.dependsOn ? possibleEdges(node) : dependsOn,
    retiredAt,
    ...retiredLoss(node),
  };
}

/**
 * The `pendingUpdate` for a retired instance that becomes the current one. An
 * update of the instance may have been interrupted before it was retired. The
 * list of retired instances does not say so, as it keeps only the possible
 * edges. So the next deploy must send every param that an update can change,
 * also those that the record does not have.
 *
 * Returns undefined if no update can change the resource. An uncertain param
 * would then force a replace.
 */
function uncertainUpdate(
  resource: BaseResource,
  instance: RetiredInstance,
): StateNode["pendingUpdate"] {
  const fields = updatableParams(resource);
  if (fields.length === 0) return undefined;
  return {
    dependsOn: instance.dependsOn,
    fields,
    ...(instance.mayLose === undefined ? {} : { deletes: instance.mayLose }),
  };
}

/**
 * If the process stops after the delete, the next deploy can still find
 * the record. An edit would normally update without reading. Make it check
 * whether the instance exists, even with drift detection off.
 */
async function* markDeleting(
  session: RecordedSession,
  resource: BaseResource,
  deleting = true,
) {
  const { node, guardsDeletes } = session;
  if (!guardsDeletes || !resource.read) return;
  // A refusal of this attempt cannot settle an earlier delete.
  if (node.pendingDelete || isCreatingRecord(node)) return;
  yield* session.persist(
    {
      ...toPersistedState(node, node.dependsOn ?? []),
      // Keep the list left by deleteRetiredInstances.
      retired: undefined,
      pendingDelete: deleting || undefined,
    },
    deleting ? "deleting" : "not-deleted",
  );
}

/**
 * The first half of a delete-first replace: deletes the retired instances
 * that the record lists, and then the resource. The records that block the
 * delete must already be deleted.
 */
async function* deleteForReplace(
  step: DurableStepRunner,
  opts: DeployContext,
  session: RecordedSession,
  shared: SharedParams,
): AsyncGenerator<any, void, any> {
  await assertApproved(opts, session.node, { consume: true });
  const deleteStep = step.scope("replace:delete");
  // A class lists retired instances only while it has a `physicalName`
  // param. One that has lost it deletes them with the record.
  yield* deleteRetiredInstances(
    deleteStep,
    opts,
    session,
    resolveResourceClass(workflowRegistry(opts), shared.resource.type)!,
    "deploy",
  );
  if (!shared.dryRun) yield* markDeleting(session, shared.resource);
  yield* deleteResourceOperation(deleteStep, {
    resource: shared.resource,
    deletion: yield* readDeletion(deleteStep, opts, shared.resource),
    dryRun: shared.dryRun,
    emit: durableEmitter(deleteStep, opts.emit),
    maxOperationAttempts: shared.maxOperationAttempts,
    remove: session.remove,
    keep: () => markDeleting(session, shared.resource, false),
    recordedParams: session.node.params,
  });
}

/**
 * The second half of a delete-first replace: creates the resource again, in
 * a new store instance, so observers can tell the replacement from the
 * resource it replaced.
 */
async function* createAfterDelete(
  step: DurableStepRunner,
  opts: DeployContext,
  session: RecordedSession,
  shared: SharedParams,
): AsyncGenerator<any, void, any> {
  const createStep = step.scope("replace:create");
  const names = yield* generateNamesStep(
    createStep,
    opts,
    shared.resource,
    nameFields(shared.resource),
    shared.unnamedParams,
  );
  const created = {
    ...shared,
    resourceParams: fillNames(shared.resource, shared.unnamedParams, names),
  };
  // The delete removed the store instance that `session` read, so a write
  // against it would conflict. The record is read again for the create.
  const recreated = yield* openStateSession(createStep, opts, shared.resource);
  const { tookOver } = yield* createResourceOperation(createStep, {
    ...created,
    emit: durableEmitter(createStep, opts.emit),
    // The persisted output describes the resource that was just deleted.
    persistedOutput: undefined,
    // The record was removed with the resource it describes.
    prior: undefined,
    // Without the retired instances, which the delete has deleted.
    replaces: { ...session.node, retired: [] },
    persist: recreated.persist,
  });
  if (tookOver) yield* reconcileTakenOver(createStep, opts, created);
}

/**
 * The records that block the delete of `id` by the edges in `records`: each
 * depends on it, or on another of them, by its edges or the edges of its
 * retired instances, and its type lists the type of what it depends on in
 * `blocksDeleteOf`.
 */
function findBlockingRecords(
  id: string,
  records: StateNode[],
  resources: BaseResource[],
  registry: ResourceRegistry,
): string[] {
  const resourceById = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  return collectDependents(
    id,
    new Map(
      records.map((node) => [
        node.id,
        [...recordedEdges(node, resourceById), ...retiredEdges(node)],
      ]),
    ),
    createBlocksDelete(records, registry),
  );
}

/**
 * Throws when records block the delete of `resource`, so that a delete-first
 * replace outside the apply graph does not delete it while they use it.
 * Only the apply graph can delete those records first, and only when the
 * resource's decide node decides the replace. A replace that is decided
 * later, after a takeover or in a refresh, waits for the next deploy.
 */
async function* assertNoBlockingDependents(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  action: ResourceAction,
  cause: LateCause,
): AsyncGenerator<any, void, any> {
  const registry = workflowRegistry(opts);
  // Lists state only when a class can block this delete, because listing
  // copies every record into the journal.
  const blockable = [...registry.values()].some((Class) =>
    Class.blocksDeleteOf.includes(resource.type),
  );
  if (!blockable) return;
  const records = yield* step.run("blocking:list", () => opts.state.values());
  const blocking = findBlockingRecords(
    resource.id,
    records,
    opts.resources,
    registry,
  );
  if (blocking.length === 0) return;
  const blocks = blocking.length === 1 ? "blocks" : "block";
  throw new Error(
    lateChangeError(resource, action, cause, {
      refusal: `${listIds(blocking.map((id) => ({ id })))} ${blocks} its delete, as ${resource.id} is replaced by deleting it first. Deploy can delete those records first only before it applies ${resource.id}`,
      remedy: `deletes ${listIds(blocking.map((id) => ({ id })))} first`,
    }),
  );
}

/**
 * Why deploy changes a resource after its apply node has run, from what
 * the graph and the journal show, so that a redelivery gives the same
 * reason. Whether an `obtain` node rotated is not part of it, as a
 * redelivery holds no values and can rotate where the first did not.
 */
export type LateCause =
  /** Create found the resource and took it over. */
  | { kind: "takeover" }
  /**
   * A refresh or a repair: deploy obtained new versions of credentials in
   * the turns of these consumers, and that changed the resource's inputs.
   * Empty when the nodes that changed them don't say whose turn it was.
   */
  | { kind: "turns"; turns: string[] };

/**
 * The error for a change that deploy decides after a resource's apply node
 * and can't make in this deploy. It names the inputs that changed and
 * which turn's rotation changed them. Only when the resource's own turn
 * did does it say that deploying again will likely fail again, as each
 * deploy that changes the resource then rotates again. A provider can still
 * keep the outputs the same after the next update, so it says "likely".
 */
function lateChangeError(
  resource: BaseResource,
  action: ResourceAction,
  cause: LateCause,
  { refusal, remedy }: { refusal: string; remedy: string },
): string {
  const { id } = resource;
  const decision = action.decision === "update" ? "update" : "replace";
  const fields =
    "replaceFields" in action
      ? action.replaceFields.flatMap(({ name }) => (name ? [name] : []))
      : "patch" in action
        ? Object.keys(action.patch)
        : [];
  const inputs = describeInputs(resource, fields);
  if (cause.kind === "takeover") {
    const differ = fields.length === 1 ? "differs" : "differ";
    return `Cannot ${decision} ${id} in this deploy: create took over an existing ${id} whose ${inputs.fields || "params"} ${differ} from the code, and ${refusal}. The next deploy decides the ${decision} before it applies ${id}, so it ${remedy}. Deploy again now.`;
  }
  const changed = `${inputs.text || "an output that it uses"} changed after deploy applied ${id}${describeTurns(id, cause.turns)}`;
  const own =
    cause.turns.length > 0 && cause.turns.every((turn) => turn === id);
  const read = inputs.outputs || "the outputs it reads";
  const advice = own
    ? `Each deploy that changes ${id} rotates that credential again, which can change ${read} again, so deploying again will likely fail in the same way. Change the code so that ${id} takes ${read} in a param that an update can change, or no longer uses ${read === "the outputs it reads" ? "them" : read}. If the provider stops changing ${read} when it updates the resource, the next deploy can ${decision} ${id}, but if it fails with this cause again, it will keep failing until the code changes.`
    : `The next deploy decides the ${decision} before it applies ${id}, so it ${remedy}. Deploy again now. Stop if that deploy fails with an error that names ${id}'s own change: deploying again won't help then, and that error says what to change.`;
  const revoked = ` Until a deploy succeeds, ${id} and the resources that this failure leaves as they are keep their credential values, which can include a value that a rotation in this deploy revoked.`;
  return `Cannot ${decision} ${id} in this deploy: ${changed}, and ${refusal}. ${advice}${revoked}`;
}

/**
 * Names `fields` of `resource`, and the outputs of other resources that
 * they take in its config. `text` reads "its param seen, which takes the
 * revision of secret:a,", and is empty without fields.
 */
function describeInputs(
  resource: BaseResource,
  fields: string[],
): { text: string; fields: string; outputs: string } {
  if (fields.length === 0) return { text: "", fields: "", outputs: "" };
  const config = (resource.config ?? {}) as Record<string, unknown>;
  const asIds = (names: Iterable<string>) =>
    listIds([...new Set(names)].map((id) => ({ id })));
  // The fields by the outputs they read, so that fields that read the same
  // outputs are named together.
  const byOutputs = new Map<string, string[]>();
  const all: string[] = [];
  for (const field of fields) {
    const read: string[] = [];
    forEachOutputRef(config[field], (token) => {
      if (isStateRef(token) || isCredentialRef(token)) return;
      if (token.resourceId === resource.id) return;
      read.push(`the ${token.path.join(".")} of ${token.resourceId}`);
    });
    all.push(...read);
    const outputs = asIds(read);
    byOutputs.set(outputs, [...(byOutputs.get(outputs) ?? []), field]);
  }
  const parts = [...byOutputs].map(([outputs, names]) =>
    outputs
      ? `${asIds(names)}, which ${names.length === 1 ? "takes" : "take"} ${outputs},`
      : asIds(names),
  );
  const names = fields.length === 1 ? "param" : "params";
  return {
    text: `its ${names} ${parts.join(" and ")}`,
    fields: `${names} ${asIds(fields)}`,
    outputs: asIds(all),
  };
}

/** Says whose change the rotation was for, or nothing when it isn't known. */
function describeTurns(id: string, turns: string[]): string {
  if (turns.length === 0) return "";
  const others = turns.filter((turn) => turn !== id);
  const whose = [
    ...(turns.includes(id) ? [`${id}'s own change`] : []),
    ...(others.length > 0
      ? [`the change to ${listIds(others.map((other) => ({ id: other })))}`]
      : []),
  ];
  return `, when deploy rotated a credential for ${whose.join(" and ")}`;
}

/**
 * Checks each record in `cascade`, before a delete-first replace deletes any
 * of them: an orphan's delete with the `rejectChange` of its class, and a
 * resource in code with its own `rejectChange`, as the replace that
 * creates it again.
 */
async function* assertCascadeAllowed(
  step: DurableStepRunner,
  opts: DeployContext,
  cascade: readonly StateNode[],
  target: StateNode,
): AsyncGenerator<any, void, any> {
  const registry = workflowRegistry(opts);
  const resourceById = new Map(
    opts.resources.map((desired) => [desired.id, desired]),
  );
  for (const record of cascade) {
    await assertApproved(opts, record, { target });
    for (const retired of record.retired ?? []) {
      await assertApproved(opts, record, { retired, target });
    }
    const id = record.id;
    const declared = resourceById.get(id);
    if (!declared) {
      assertOrphanDeleteAllowed(registry, record);
      continue;
    }
    if (!declared.rejectChange) continue;
    // As in the planner. `validateKnownParams` already ran a requested
    // dependent's `rejectChange` through `decideAction`, which skips it with
    // --override-loss-protection.
    if (findReplaceOverride(opts.overrides, id)) continue;
    // A step, as deriveParams is user code and need not be deterministic.
    const params = yield* step.run(
      `params:${encodeURIComponent(id)}`,
      async () => {
        // The dependent is created again, with a new name.
        const unnamed = await readPlanParams(declared, {
          recordedOutputs: opts.recordedOutputs,
        });
        return fillNames(
          declared,
          unnamed,
          unknownNames(declared),
        ) as DurableObject;
      },
    );
    assertChangeAllowed(
      id,
      declared.rejectChange,
      record.params,
      params,
      {
        replace: true,
      },
      undefined,
      declared.schema,
    );
  }
}

/**
 * Deletes one resource. A resource with no persisted record was never created
 * — or has already been deleted — and is skipped, which is also what makes
 * the sweep of a partly-deleted deployment idempotent. The retired instances
 * that the record lists are deleted first. If the record's type differs from
 * `declared`'s type, the record's own class deletes it. `step` must already
 * be scoped to the resource.
 *
 * Returns whether it removed a record. A dry run removes none.
 */
export async function* deleteResource(
  step: DurableStepRunner,
  declared: BaseResource,
  opts: DurableWorkflowOptions,
  workflow: "deploy" | "destroy",
  /** Added to the delete's lifecycle events. */
  cause: Pick<OperationLifecycleEvent, "reason" | "replacedDependency"> = {},
): AsyncGenerator<any, boolean, any> {
  const session = yield* openStateSession(step, opts, declared);
  if (!session.node) return false;
  await assertApproved(opts, session.node, { workflow, consume: true });
  // The classes in code win in the registry, so a record of the declared
  // type resolves to the declared class.
  const Resource = resolveRecordClass(workflowRegistry(opts), session.node);
  if (!Resource) {
    throw new Error(
      `No class is registered for type ${session.node.type}, the type of ` +
        `the state record of ${declared.id}. Cleanup keeps such a ` +
        `record, so destroy should not reach it.`,
    );
  }
  const resource =
    session.node.type === declared.type
      ? declared
      : instantiateRecord(Resource, session.node);
  resource.setOutput(session.node.output);
  // Holds the values that the code still has, for `state` of the deletes.
  hideSensitive(declared, declared.config as Record<string, unknown>);

  const refused = yield* deleteRetiredInstances(
    step,
    opts,
    session,
    Resource,
    workflow,
  );
  const emit = durableEmitter(step, opts.emit);
  const { node } = session;
  // State cannot tell which instance of a record a dependent uses, so destroy
  // can reach a record whose retired instance is still in use while its
  // current one is not. Deleting the current instance anyway lets the next
  // destroy make progress. The oldest retired instance that is left becomes
  // the record's current instance.
  const [promoted, ...rest] = refused?.remaining ?? [];
  if (!opts.dryRun) yield* markDeleting(session, resource);
  let writing = false;
  try {
    yield* deleteResourceOperation(step, {
      resource,
      deletion: yield* readDeletion(step, opts, resource),
      dryRun: opts.dryRun,
      emit: (event) => emit({ ...event, ...cause }),
      maxOperationAttempts: opts.maxOperationAttempts,
      remove: promoted
        ? () => {
            writing = true;
            return session.persist(
              {
                ...toPersistedState(
                  {
                    ...node,
                    pendingUpdate: uncertainUpdate(resource, promoted),
                    recentUpdates: undefined,
                    needsRead: undefined,
                    pendingDelete: undefined,
                    // The retired instance didn't keep its mark.
                    hasLateOutput: true,
                    lastOperation: "create",
                    config: promoted.config,
                    params: promoted.params,
                    output: promoted.output,
                  },
                  promoted.dependsOn,
                ),
                retired: rest,
              },
              "promoted",
            );
          }
        : session.remove,
      keep: async function* () {
        writing = true;
        yield* markDeleting(session, resource, false);
        writing = false;
      },
      recordedParams: node.params,
      creating: isCreatingRecord(node),
    });
  } catch (error) {
    if (!refused || writing || mustPropagate(error)) throw error;
    // Both errors are reported, the refusal first, as it came first.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${refused.error.message} Destroy then failed to delete the current instance: ${reason}. The record stays in state with its instances that are left, and the next destroy tries to delete them again.`,
      { cause: error },
    );
  }
  if (refused) {
    const kept =
      rest.length === 0
        ? "the retired instance as its current one. The next destroy tries to delete it"
        : "the retired instances, the oldest as its current one. The next destroy tries to delete them";
    throw new Error(
      `${refused.error.message} Destroy deleted the current instance, and the record keeps ${kept} again.`,
      { cause: refused.error.cause },
    );
  }
  // In a dry run, the record stays.
  return !opts.dryRun;
}

/**
 * Reads what a `delete` of `resource` is told about the delete, when its
 * type takes it: the resources whose state records depend on it now, and the
 * retired instances that depend on it. Listed just before the delete, so
 * that it leaves out the dependents that deploy has already deleted. The
 * step returns only the dependents, as its result is copied into the
 * journal.
 */
async function* readDeletion(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
): AsyncGenerator<any, ResourceDeletion | undefined, any> {
  if (!resource.deleteTakesDependents || opts.dryRun) return undefined;
  const resourceById = new Map(
    opts.resources.map((desired) => [desired.id, desired]),
  );
  const dependents = yield* step.run("dependents", async () =>
    (await opts.state.values()).flatMap((node) => {
      if (node.id === resource.id) return [];
      const { id, type } = node;
      return [
        ...(recordedEdges(node, resourceById).includes(resource.id)
          ? [{ id, type, params: node.params }]
          : []),
        ...retiredDependents(node, resource.id),
      ];
    }),
  );
  return { dependents };
}

/** The retired instances that `node` lists and that depend on `id`. */
function retiredDependents(node: StateNode, id: string) {
  return (node.retired ?? [])
    .filter((instance) => instance.dependsOn.includes(id))
    .map((instance) => ({
      id: node.id,
      type: node.type,
      params: instance.params,
    }));
}

/**
 * `readDeletion` for a retired instance. The dependents in code are left
 * out, as they have moved to the replacement. The retired instances of other
 * records that depend on the resource are added. The cleanup deletes them
 * first, except when retired instances depend on each other, as the retired
 * members of a cycle do.
 */
async function* readRetiredDeletion(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
): AsyncGenerator<any, ResourceDeletion | undefined, any> {
  if (!resource.deleteTakesDependents || opts.dryRun) return undefined;
  const inCode = new Set(opts.resources.map((desired) => desired.id));
  const dependents = yield* step.run("dependents", async () =>
    (await opts.state.values()).flatMap((node) => {
      if (node.id === resource.id) return [];
      const { id, type } = node;
      return [
        ...(!inCode.has(id) && possibleEdges(node).includes(resource.id)
          ? [{ id, type, params: node.params }]
          : []),
        ...retiredDependents(node, resource.id),
      ];
    }),
  );
  return { dependents };
}

/**
 * Deletes the retired instances that the record of `session` lists. For each
 * instance, oldest first:
 *
 * 1. Delete the instance with `Resource`.
 * 2. Remove the instance from the list, with a write against the record that
 *    the previous step left.
 *
 * When the provider refuses a delete, the instance stays retired, the error
 * names the resources in code that depend on the resource, and the later
 * instances are still deleted. State cannot tell which instance of a record
 * a dependent uses, so the refused instance can be one that a later
 * instance of another record uses, while this record's later instances are
 * free. Deploy then throws one error that names every refusal. Destroy gets
 * it back, with the instances that are left, and goes on to the current
 * instance.
 */
async function* deleteRetiredInstances(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  session: Extract<ResourceStateSession, { node: StateNode }>,
  Resource: ResourceClass<any, any, any>,
  workflow: "deploy" | "destroy",
  indexes?: number[],
): AsyncGenerator<
  any,
  { error: Error; remaining: RetiredInstance[] } | undefined,
  any
> {
  const { node } = session;
  const instances = node.retired ?? [];
  const kept: RetiredInstance[] = [];
  const refusals: unknown[] = [];
  for (const [index, instance] of instances.entries()) {
    if (indexes && !indexes.includes(index)) {
      kept.push(instance);
      continue;
    }
    await assertApproved(opts, node, {
      retired: instance,
      workflow,
      consume: true,
    });
    const scoped = step.scope(`retired:${index}`);
    const retired = instantiateRecord(Resource, { ...node, ...instance });
    const emit = durableEmitter(scoped, opts.emit);
    const deletion = yield* readRetiredDeletion(scoped, opts, retired);
    let writing = false;
    try {
      yield* deleteResourceOperation(scoped, {
        resource: retired,
        deletion,
        dryRun: opts.dryRun,
        emit: (event) =>
          emit(
            event.event === "reconciler.operation.lifecycle"
              ? { ...event, reason: "retired" }
              : event,
          ),
        maxOperationAttempts: opts.maxOperationAttempts,
        remove: () => {
          writing = true;
          return session.persist(
            {
              // Every record that lists retired instances was written by
              // code that records edges.
              ...toPersistedState(node, node.dependsOn!),
              retired: [...kept, ...instances.slice(index + 1)],
            },
            `retired:${index}`,
          );
        },
        recordedParams: instance.params,
      });
    } catch (error) {
      // Only the provider's refusal is explained. A failed state write, such
      // as a `VersionConflict`, an infrastructure error, a lost hold and a
      // cancellation keep their class, which the runtime, the deployment hold
      // and the graphs of deploy and destroy act on.
      if (writing || mustPropagate(error)) throw error;
      kept.push(instance);
      refusals.push(error);
    }
  }
  if (refusals.length === 0) return undefined;
  const refusal = retiredDeleteError(opts, node.id, refusals, workflow);
  // Destroy goes on to the current instance. See `deleteResource`.
  if (workflow === "destroy") return { error: refusal, remaining: kept };
  throw refusal;
}

/**
 * Whether an error from a delete must be rethrown as it is, so that the
 * runtime, the deployment hold and the graphs of deploy and destroy can act
 * on its class. This is the case for an infrastructure error, a lost hold
 * and a cancellation.
 */
function mustPropagate(error: unknown): boolean {
  return (
    InfrastructureError.is(error) ||
    DeploymentHoldLostError.is(error) ||
    error instanceof WorkflowCancelledError
  );
}

/**
 * The error for the refused deletes of a record's retired instances, which
 * names each refusal. Its cause is the first refusal.
 */
function retiredDeleteError(
  opts: DurableWorkflowOptions,
  id: string,
  errors: unknown[],
  workflow: "deploy" | "destroy",
): Error {
  const [error] = errors;
  const reason = errors
    .map((each) => (each instanceof Error ? each.message : String(each)))
    .join("; ");
  const what =
    errors.length === 1
      ? "a retired instance"
      : `${errors.length} retired instances`;
  // Destroy has deleted every record that depends on the record before it
  // reaches the record, except the other members of its cycle. It then
  // deletes the current instance, and `deleteResource` adds the outcome of
  // that delete to this message.
  if (workflow === "destroy") {
    return new Error(`Cannot delete ${what} of ${id}: ${reason}.`, {
      cause: error,
    });
  }
  const dependents = opts.resources
    .filter(
      (desired) => desired.id !== id && getDependencyIds(desired).includes(id),
    )
    .map((desired) => desired.id)
    .sort();
  const named =
    dependents.length > 0
      ? ` These resources in code depend on ${id}, and deploy treats them as using its replacement: ${dependents.join(", ")}. If one of them still uses ${errors.length === 1 ? "the retired instance" : "a retired instance"}, change it so that deploy updates it.`
      : "";
  const stays =
    errors.length === 1
      ? "The instance stays retired, and the next deploy tries to delete it"
      : "The instances stay retired, and the next deploy tries to delete them";
  return new Error(
    `Cannot delete ${what} of ${id}: ${reason}.${named} ${stays} again.`,
    { cause: error },
  );
}

/**
 * Deletes the retired instances that the record of `resource` lists, with
 * `Resource`, and leaves the record in place. `step` must already be scoped
 * to the record.
 */
export async function* deleteRetiredOf(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
  Resource: ResourceClass<any, any, any>,
  indexes?: number[],
): AsyncGenerator<any, void, any> {
  const session = yield* openStateSession(step, opts, resource);
  if (!session.node) return;
  const refused = yield* deleteRetiredInstances(
    step,
    opts,
    session,
    Resource,
    indexes ? "destroy" : "deploy",
    indexes,
  );
  // A partial destroy stops here. The current instance is in another region.
  if (refused) throw refused.error;
}

export async function* warnUnregistered(
  scope: DurableStepRunner,
  opts: DurableWorkflowOptions,
  node: StateNode,
  keptDependencies: string[],
  workflow: "deploy" | "destroy",
): AsyncGenerator<any, void, any> {
  const emit = durableEmitter(
    scope.scope(encodeURIComponent(node.id)),
    opts.emit,
  );
  yield* emit({
    level: "warn",
    event: "reconciler.orphan-deletion.skipped",
    ...eventContext(node.group),
    reason: "resource-type-not-registered",
    workflow,
    resourceId: node.id,
    resourceType: node.type as ResourceType,
    keptDependencies,
  });
}

/**
 * Makes a resource from its state record, so that it can be deleted with no
 * declaration in code.
 */
export function instantiateRecord(
  Resource: NonNullable<ReturnType<typeof resolveResourceClass>>,
  node: StateNode,
): BaseResource {
  // The recorded config was checked when it was declared, and may not pass
  // a validator that has changed since, so `declareDetached` turns the
  // checks off.
  const resource = declareDetached(
    () => new Resource(node.id, { config: node.config }) as BaseResource,
  );
  resource.id = node.id;
  resource.group = node.group ?? null;
  resource.setOutput(node.output);
  return resource;
}

/**
 * Reads the persisted record once and binds the writes conditional on it.
 *
 * The snapshot is the precondition: it names the exact store instance and
 * version the record was read at, so a write made against it cannot land on a
 * record another writer has moved on.
 */
export async function* openStateSession(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
): AsyncGenerator<any, ResourceStateSession, any> {
  const recorded: ResourceSnapshot & { guardsDeletes?: boolean } =
    yield* step.run("persisted-record", async () => ({
      ...(await opts.state.snapshot(resource.id)),
      guardsDeletes: true,
    }));
  const { guardsDeletes = false, unhidden, ...snapshot } = recorded;
  // Each write is made against `ref.current`, and moves it to the record
  // that the write left.
  const ref: SnapshotRef = { current: snapshot };
  const persist = persistResourceState(step, opts, resource, ref);
  const node = toStateNode(snapshot);
  if (!node) return { guardsDeletes, node: undefined, persist };

  return {
    guardsDeletes,
    unhidden,
    node,
    persist,
    remove: removeResourceState(step, opts, resource, ref),
  };
}

function stateKey(
  step: DurableStepRunner,
  name: string,
  resource: BaseResource,
  stage?: string,
) {
  return `state:${name}:${resource.id}${stage ? `:${stage}` : ""}${step.stateKey ? `:${step.stateKey}` : ""}`;
}

function urlsFor(
  resource: BaseResource,
  record: PersistedResourceState,
): string[] {
  if (record.lastOperation === "creating" || record.needsRead) return [];
  return recordedUrls(resource, record);
}

/**
 * State writes go through the workflow store, never through the state backend:
 * the store stamps the write with the step that made it, so the applied-step
 * ledger and the state change commit together. Replaying then returns the
 * recorded result instead of retrying a compare-and-set that would now fail.
 *
 * Create and update take the same path. For a new resource the snapshot has
 * `null` state, so a writer that created the record first causes a version
 * conflict.
 *
 * The hold can be lost while a provider call runs, so a write checks the
 * lease again. The record then stays as the last write left it, and the next
 * deploy recovers from it.
 */
function persistResourceState(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
  ref: SnapshotRef,
): PersistState {
  return async function* (next, stage) {
    const store = step.store(opts.state.recordStore, {
      id: opts.state.storeId(resource.id),
    });
    const { current } = ref;
    if (next === null) assertNoRetired(resource, current);
    const result = yield* store.updateFrom(
      stateKey(step, "persist", resource, stage),
      current,
      // Does not run for a write that an earlier delivery made.
      () => {
        if (opts.lease.lost) throw holdLost(opts);
        const saved = next && recordForWrite(current.state, next);
        if (!saved) return null;
        // A write of only the edges can carry the addresses of an old record.
        const { urls: _, ...record } = saved;
        const urls = urlsFor(resource, saved);
        return urls.length ? { ...record, urls } : record;
      },
    );
    if (!result.updated) {
      throw new VersionConflict(
        resource.id,
        current.version,
        result.actualVersion,
        CONFLICT_EXPLANATION,
      );
    }
    ref.current = {
      state: result.state,
      instanceId: current.instanceId,
      version: result.version,
    };
  };
}

// The deployment hold keeps other deploys out, so the record was moved by a
// writer that the hold does not stop. One is this deploy itself: an earlier
// delivery that ran another version of notation wrote the record under steps
// that this version does not replay, so this version's write starts from an
// older version.
const CONFLICT_EXPLANATION =
  "The record changed after this deploy read it, so the deploy stopped before this write. " +
  "This happens when an earlier delivery of the same deploy ran another version of notation, " +
  "or when something outside the deployment hold wrote the record. " +
  "Run the command again: a new deploy starts from the record as it is now";

function holdLost({ lease }: DurableWorkflowOptions): DeploymentHoldLostError {
  return new DeploymentHoldLostError(lease.deploymentId, lease.executionId);
}

/** Like `persistResourceState`, checks the lease before it changes state. */
function removeResourceState(
  step: DurableStepRunner,
  opts: DurableWorkflowOptions,
  resource: BaseResource,
  ref: SnapshotRef,
): RemoveState {
  return async function* () {
    const store = step.store(opts.state.recordStore, {
      id: opts.state.storeId(resource.id),
    });
    const { current } = ref;
    assertNoRetired(resource, current);
    // A removal has no callback to check the lease in. If the record has
    // moved, an earlier delivery removed it, or another execution wrote it,
    // and `deleteFrom` then changes nothing.
    if (opts.lease.lost) {
      const now = await opts.state.snapshot(resource.id);
      if (
        now.instanceId === current.instanceId &&
        now.version === current.version
      ) {
        throw holdLost(opts);
      }
    }
    const result = yield* store.deleteFrom(
      stateKey(step, "delete", resource),
      current,
    );
    if (!result.deleted) {
      throw new VersionConflict(
        resource.id,
        current.version,
        result.actualVersion,
        CONFLICT_EXPLANATION,
      );
    }
  };
}

/**
 * Rule 2 of the retired instances: a record that lists retired instances is
 * not removed, as that would leave them in the provider with no record.
 */
function assertNoRetired(resource: BaseResource, snapshot: ResourceSnapshot) {
  if (!snapshot.state?.retired?.length) return;
  throw new Error(
    `Cannot remove the state record of ${resource.id}: it lists retired instances that deploy has not deleted yet`,
  );
}
