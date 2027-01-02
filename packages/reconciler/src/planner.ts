import { randomUUID } from "node:crypto";
import {
  assertRequiredOutputs,
  containsUnknownAfterApply,
  diffParams,
  paramChanges,
  displayParams,
  fillPhysicalNames,
  findCredentialMarkers,
  isCredentialMarker,
  isCredentialSource,
  hideSensitive,
  onlyReplaceChanges,
  validateParams,
  type BaseCredentialSource,
  type BaseResource,
  type CredentialMarker,
  type RecordedOutputs,
  type ResourceType,
} from "@notation/resource";
import {
  isCreatingRecord,
  publicUrlsById,
  type StateBackend,
  type StateNode,
} from "@notation/state";
import { buildApplyGraph, placeholderUseError } from "./apply-graph";
import {
  checkAwsStage,
  type AwsSession,
  type SavedTargetBackend,
} from "./aws-target";
import { assertDependenciesPresent } from "./dependency-graph";
import {
  assertCycleDeployable,
  isCycle,
  orderDeployUnits,
  type DeployUnit,
} from "./cycles";
import {
  assertNoHiddenCredential,
  assertNoReplaceOnlyCredential,
  credentialConsumers,
  credentialKey,
  findCredentialConsumers,
  getChangedCredentials,
  setRecordedOutput,
  takesCredential,
} from "./credentials";
import { toEmitStep, type ReconcilerEventEmitter } from "./events";
import {
  applyDriftDetection,
  readDriftOperation,
  canRecoverCreate,
  otherInstances,
} from "./operations";
import { sweepSteps, sweptRecords } from "./orphan-sweep";
import {
  assertChangeAllowed,
  assertOrphanDeleteAllowed,
  decideAction,
  copyLoss,
  deletionLoss,
  decideRecovery,
  getDependencyIds,
  keepsResource,
  mayUpdateUnread,
  mergeDiffs,
  mergeChanges,
  paramsWithoutChange,
  recordedEdges,
  retiredEdges,
  withDrift,
  withPossibleDrift,
  withUndoneDrift,
  type Plan,
  type PlanNode,
  type ResourceAction,
  UNKNOWN_AFTER_APPLY,
} from "./plan";
import {
  resolveRecordClass,
  workflowRegistry,
  type ResourceRegistry,
} from "./resource-registry";
import {
  assertNamesNotSupplied,
  recordedNames,
  nameFields,
  isRequestedOnly,
  replaceOrder,
  unknownNames,
} from "./physical-names";
import { readRecordedOutputs } from "./recorded-outputs";
import {
  assertNoPassedCredential,
  assertOverrides,
  requestedIds,
  instanceHash,
  findReplaceOverride,
  withStateIdentifiers,
  type Overrides,
} from "./overrides";
import {
  dependsOnCreation,
  loadSourceValue,
  readAndDecideSource,
  replacementSourceError,
} from "./sources";
import { prefetchSources, prefetchedFor } from "./prefetch";
import {
  mintedCredentials,
  rotatesForWrite,
  throwIfUnobtainable,
  type UnobtainableCredential,
} from "./unobtainable-credential";
import { assertSameType } from "./resource-type";
import {
  comparedSchema,
  messageScrubber,
  recordHider,
  scrubFailure,
} from "./sensitive";
import { readPlanParams } from "./sensitive-outputs";
import { createStepRunner, runOperation } from "./step-runner";

/**
 * Throws if a resource with no `read` lacks a required output in its state
 * record. Does nothing for a resource with no record, a "creating" record, or
 * a `read`.
 */
export function assertOutputsRecoverable(
  resource: BaseResource,
  stateNode: StateNode | undefined,
): void {
  if (!stateNode || isCreatingRecord(stateNode) || resource.read) return;
  assertRequiredOutputs(
    resource,
    stateNode.output,
    "The resource's type has no read, so deploy can't fill them in. Remove the resource from the code, deploy, then add it back, so that it is created again.",
  );
}

type WorkingNode = PlanNode & { params: Record<string, unknown> };

export type CreatePlanOptions = {
  resources: BaseResource[];
  state: StateBackend & SavedTargetBackend;
  /** Required for a stage with AWS resources. */
  aws?: () => Promise<AwsSession>;
  /** What the user passed as `--confirm-target`. */
  confirmTarget?: string;
  driftDetection?: boolean;
  emit?: ReconcilerEventEmitter;
  maxOperationAttempts?: number;
  /** As for deploy: the classes of the types that only orphans have. */
  registry?: ResourceRegistry;
  /** The replaces and the credentials that the user asked for. */
  overrides?: Overrides;
  /**
   * The key of the deployment's state. With it, each node of a resource in
   * code that has a record gets its instance hash. Required with
   * `overrides`.
   */
  deploymentId?: string;
  /** The app, for the `read` of each source. */
  app: string;
  /** The stage, for the `read` of each source. */
  stage: string;
  /** The execution ID that each source's `read` receives. Defaults to a new one. */
  executionId?: string;
};

export async function createPlan(options: CreatePlanOptions): Promise<Plan> {
  const { resources, state, aws, confirmTarget, app, stage } = options;
  const records = await state.values();
  await checkAwsStage(
    {
      deploymentId: options.deploymentId ?? `${app}:${stage}`,
      resources,
      records,
      state,
      aws,
      confirmTarget,
    },
    "plan",
  );
  return planRecords(options, records);
}

/** Plans against one snapshot of the records. The caller checks the target. */
export async function planRecords(
  {
    resources,
    driftDetection,
    emit,
    maxOperationAttempts,
    registry,
    overrides,
    deploymentId,
    app,
    stage,
    executionId = randomUUID(),
  }: Omit<CreatePlanOptions, "state" | "aws" | "confirmTarget">,
  saved: StateNode[],
): Promise<Plan> {
  const stateNodes = saved.map(recordHider({ resources, registry }));
  const resourceById = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  const emitStep = toEmitStep(emit);
  const nodes: WorkingNode[] = [];
  assertDependenciesPresent(resources);

  // Use one snapshot throughout the plan, including during an ID upgrade.
  const stateById = new Map(stateNodes.map((node) => [node.id, node]));
  const state = { get: async (id: string) => stateById.get(id) };
  if (overrides) {
    if (deploymentId === undefined) {
      throw new Error("createPlan needs deploymentId to plan --replace.");
    }
    assertOverrides(overrides, {
      resources,
      records: stateNodes,
      deploymentId,
      point: "plan",
    });
  }
  // The overrides that each UnobtainableCredentialError gives, with the
  // hashes that deploy requires.
  const identified =
    overrides && deploymentId !== undefined
      ? withStateIdentifiers(overrides, {
          resources,
          records: stateNodes,
          deploymentId,
        })
      : overrides;
  const recordedOutputs = await readRecordedOutputs(resources, state);
  const prefetched = await prefetchSources({
    resources,
    recordedOutputs,
    point: "plan",
    executionId,
    app,
    stage,
    emit,
  });
  // The credentials that deploy cannot get. Plan goes on as if `--credential`
  // passed each, and fails after the last resource with all of them.
  const unobtainable: UnobtainableCredential[] = [];
  // The edges in state as deploy finds them when it replaces a resource.
  // Deploy writes the edges in code for each resource it reaches, so a
  // resource takes those once it is planned.
  const edgesById = new Map(
    stateNodes.map((node) => [node.id, recordedEdges(node, resourceById)]),
  );
  // The edges of the retired instances that each record lists, as deploy
  // finds them. A retired instance that depends on a resource blocks its
  // delete as the record does.
  const retiredEdgesById = new Map(
    stateNodes.map((node) => [node.id, retiredEdges(node)]),
  );
  const classes = workflowRegistry({ resources, registry });
  const units = orderDeployUnits(resources);
  // Loads the outputs of each unit from state, and checks each cycle as
  // deploy does before it changes anything. A cycle is checked after the
  // outputs of the units before it are loaded.
  for (const unit of units) {
    for (const member of await loadUnit(unit, state)) {
      if (!isCycle(unit)) await loadOutput(member, state);
    }
    await assertCycleDeployable(unit, recordedOutputs);
  }
  // Builds deploy's apply graph. Plan uses it to find the records that each
  // delete-first replace deletes first, and to plan each resource after
  // every node that deploy runs before it decides the resource.
  const graph = buildApplyGraph({
    units,
    records: stateNodes,
    registry: classes,
    credentials: credentialConsumers(resources),
    requested: requestedIds(overrides),
  });
  // The resources that deploy deletes before a replaced resource, by ID, with
  // the ID of the replaced resource.
  const cascaded = new Map<string, string>();
  // The resources that deploy creates, or creates again, unless a value that
  // plan does not know turns out to be the one in the record. A resource is
  // not in here if its replace depends only on what an update of another
  // returns, as many updates change no output. Plan shows such a replace, but
  // does not refuse it, because the deploy may well succeed.
  const renewed = new Set<string>();

  // As deploy does in `reconcileSource`: plan reads every source.
  const planSource = async (
    source: BaseCredentialSource,
  ): Promise<WorkingNode> => {
    const { stateNode, params } = await planKnownParams(
      source,
      state,
      "plan",
      recordedOutputs,
    );
    const record =
      stateNode && !isCreatingRecord(stateNode) ? stateNode : undefined;
    const node = {
      id: source.id,
      type: source.type,
      params,
      dependsOn: getDependencyIds(source),
    };
    if (containsUnknownAfterApply(params)) {
      // The read needs every param, so the revision is unknown, and so is
      // the version of the credential.
      source.setOutput(null as any);
      if (!record) return { ...node, decision: "create" };
      const schema = comparedSchema(source, record.params, params);
      const { diff, changed } = diffParams(schema, record.params, params, {
        canUpdate: true,
      });
      return {
        ...node,
        decision: "update",
        diff,
        changes: paramChanges(schema, record.params, params, changed, "state"),
      };
    }
    const { decision, output, diff, changes } = await runOperation(
      readAndDecideSource(
        createStepRunner(),
        () => emitStep,
        source,
        params,
        async () => ({
          id: source.id,
          executionId,
          app,
          stage,
          ...prefetchedFor(prefetched, source),
        }),
        record,
      ),
    ).catch((error) => {
      throw scrubFailure(
        error,
        messageScrubber(source.schema, params, record?.output),
      );
    });
    source.setOutput(output);
    return { ...node, decision, ...(diff ? { diff, changes } : {}) };
  };

  /** Reads a resource that deploy is sure to update, as deploy does too. */
  const readRemote = (resource: BaseResource, stateNode: StateNode) =>
    runOperation(
      readDriftOperation(createStepRunner(), {
        resource,
        resourceParams: stateNode.params,
        persistedOutput: stateNode.output,
        emit: emitStep,
        maxOperationAttempts,
      }),
    ).catch((error) => {
      throw scrubFailure(
        error,
        messageScrubber(resource.schema, stateNode.params, stateNode.output),
      );
    });

  const lostCredentials = new Map<string, CredentialMarker[]>();
  const planResource = async (
    resource: BaseResource,
    cycle: DeployUnit | undefined,
    detectDrift = driftDetection,
  ): Promise<WorkingNode> => {
    if (isCredentialSource(resource)) return planSource(resource);
    const known = await planKnownParams(
      resource,
      state,
      "plan",
      recordedOutputs,
    );
    const { stateNode } = known;
    let { params } = known;
    const dependsOn = getDependencyIds(resource);
    const afterRenewed = dependsOn.some((id) => renewed.has(id));
    const replaceOverride = findReplaceOverride(overrides, resource.id);
    // Deploy creates the resource, or takes over what an earlier create made.
    const recovers = isCreatingRecord(stateNode);
    const decided =
      recovers && canRecoverCreate(resource)
        ? decideRecovery(resource, stateNode!, params)
        : decideAction({
            resource,
            stateNode,
            params,
            replaceOverride,
            mayKeep: !afterRenewed,
          });
    // Deploy reads the resource for drift when it finds no change. If only
    // params that plan does not know can change the resource, deploy may find
    // no change, so plan reads it too.
    const unchangedParams =
      decided.decision === "update"
        ? paramsWithoutChange(resource, stateNode!, params)
        : undefined;
    // Deploy reads a cycle's placeholder before it updates it, as the other
    // members refer to it. If the read finds it gone, or with drift that
    // forces a replace, deploy creates it again before any update.
    const updatesPlaceholder =
      decided.decision === "update" &&
      Boolean(cycle?.placeholders.includes(resource));
    const detected = await runOperation(
      applyDriftDetection(createStepRunner(), {
        action:
          unchangedParams || updatesPlaceholder
            ? { decision: "noop" }
            : decided,
        // A requested replace creates the resource again, so a read of it
        // would change nothing.
        driftDetection: replaceOverride ? false : detectDrift,
        resource,
        resourceParams: unchangedParams ?? params,
        recentUpdates: stateNode?.recentUpdates,
        // Deploy replaces a placeholder with such drift before any update.
        onlyPossible: unchangedParams !== undefined && !updatesPlaceholder,
        persistedOutput: stateNode?.output,
        emit: emitStep,
        maxOperationAttempts,
      }),
    ).catch((error) => {
      throw scrubFailure(
        error,
        messageScrubber(
          resource.schema,
          params,
          stateNode?.params,
          stateNode?.output,
        ),
      );
    });
    const replacesPlaceholder =
      updatesPlaceholder && !keepsResource(detected.decision);
    let action: ResourceAction = detected;
    if (decided.decision === "update") {
      if (replacesPlaceholder) action = withDrift(decided, detected);
      else if (unchangedParams) action = withPossibleDrift(decided, detected);
      else if (detectDrift && resource.read) {
        const driftRead = await readRemote(resource, stateNode!).catch(
          (error) => {
            if (!mayUpdateUnread(stateNode!)) throw error;
          },
        );
        action = driftRead
          ? withUndoneDrift(decided, {
              resource,
              stateNode: stateNode!,
              params,
              driftRead,
            })
          : decided;
      } else action = decided;
    }
    if (action.decision === "drift-update") {
      // The update can inherit only credentials that the remote still has.
      // Use the same comparison as durable/reconcile before obtainCredentials.
      const lost = getChangedCredentials(action.patch, {
        ...stateNode?.params,
        ...action.remote,
      });
      if (lost.length) lostCredentials.set(resource.id, lost);
    }

    // As deploy does before it reaches the resources that take a credential
    // of this one. See `mintNeededCredentials`. A resource that deploy
    // deletes first for a replace of another is created again, with new
    // credentials.
    const rotates =
      stateNode &&
      !isCreatingRecord(stateNode) &&
      keepsResource(action.decision) &&
      !cascaded.has(resource.id)
        ? await mintedCredentials({
            producer: resource,
            record: stateNode,
            consumers: findCredentialConsumers(resource, resources).map(
              (consumer) => ({
                resource: consumer,
                record: stateById.get(consumer.id),
              }),
            ),
            recordedOutputs,
            overrides: identified,
            deploymentId,
            unobtainable,
          })
        : [];

    const replaceFields =
      "replaceFields" in action ? action.replaceFields : undefined;
    const replacedDependency = cascaded.get(resource.id);
    const replaced = Boolean(replaceFields || replacedDependency);
    // As deploy does for a resource that it does not keep. Deploy may keep a
    // resource whose replace is only possible.
    const certain = replaceFields?.some((field) => field.known) ?? false;
    // Deploy updates the resource in place of this replace if one of the
    // unknown params changes.
    const updateInstead =
      unchangedParams !== undefined &&
      !replacesPlaceholder &&
      action.decision === "drift-replace";
    if (
      replaced && !recovers
        ? certain ||
          (afterRenewed && !updateInstead) ||
          (replacedDependency !== undefined && renewed.has(replacedDependency))
        : !keepsResource(action.decision)
    ) {
      renewed.add(resource.id);
      assertNoPassedCredential(overrides, resource);
    }
    // A resource deleted in a cascade is deleted before it is created again,
    // whatever its class.
    const order = replacedDependency
      ? "delete-first"
      : replaceOrder(resource, isRequestedOnly(replaceFields ?? []));

    // A resource with no `read` can't recover a missing output, and update
    // doesn't write one. A replace, including one that is only possible,
    // creates the resource again. Deploy checks again once the decision is
    // known.
    if (!replaced) assertOutputsRecoverable(resource, stateNode);

    // A create-first replace deletes no dependent in advance. A record that
    // deploy applies before it decides the replace loses only its retired
    // instances, which the plan shows with the other retired instances. After
    // a takeover, deploy does not delete other records for the replace, and
    // fails it if one of them blocks the delete.
    if (replaceFields && order === "delete-first" && !recovers) {
      const unorderable = graph.unorderable.get(resource.id);
      if (unorderable && renewed.has(resource.id)) throw unorderable;
      // A placeholder is planned before the members that need its outputs. A
      // replace that is only possible is not refused, as deploy may keep the
      // resource.
      const uses = (graph.placeholderUses.get(resource.id) ?? []).filter(
        ({ placeholder }) => keepsResource(nodeById.get(placeholder)!.decision),
      );
      if (certain && uses.length > 0)
        throw placeholderUseError(resource.id, uses);
      for (const node of graph.nodes) {
        if (node.kind !== "del-for" || node.replaced !== resource.id) continue;
        const id = node.resourceId;
        // The first replace that reaches a record deletes it. A replace that
        // deploy may not make gives way to one that it makes.
        const first = cascaded.get(id);
        if (
          node.retiredOnly ||
          (first !== undefined &&
            (renewed.has(first) || !renewed.has(resource.id)))
        ) {
          continue;
        }
        cascaded.set(id, resource.id);
        edgesById.delete(id);
        retiredEdgesById.delete(id);
      }
    }

    // As deploy lists them for the delete: by the edges in state for a
    // resource it has not reached, and by the edges in code for one it has.
    // A create-first replace deletes the resource after deploy has moved its
    // dependents in code to the replacement.
    const brokenDependents =
      replaceFields &&
      order === "delete-first" &&
      resource.deleteTakesDependents
        ? [...edgesById]
            .filter(
              ([id, edges]) =>
                id !== resource.id &&
                resourceById.has(id) &&
                edges.includes(resource.id),
            )
            .map(([id]) => id)
            .sort()
        : [];

    if (replaced) {
      // A replacement's output is unknown until it has been created again,
      // so its dependents plan against unknown params, as they would for a
      // resource with no state.
      resource.setOutput(null as any);
      // Deploy generates a new name for the resource that it creates again.
      params = hideSensitive(
        resource,
        fillPhysicalNames(known.unnamed, unknownNames(resource)),
      );
    } else if (
      action.decision === "drift-recreate" ||
      stateNode?.pendingDelete
    ) {
      // Deploy may have to recreate an instance even when plan skips drift
      // detection. Its old provider ID and computed outputs can change.
      resource.setOutput(outputsAfterRecreate(resource, params));
    } else if (
      action.decision === "update" ||
      action.decision === "drift-update"
    ) {
      resource.setOutput(
        outputsAfterUpdate(
          resource,
          {
            ...resource.output,
            ...(action.decision === "drift-update" ? action.observed : {}),
          },
          params,
        ),
      );
    }
    if (rotates.length > 0) {
      // The new version is unknown until deploy rotates the credential, so
      // the resources that take it plan an update.
      resource.setOutput({
        ...resource.output,
        ...Object.fromEntries(
          rotates.map((name) => [name, UNKNOWN_AFTER_APPLY]),
        ),
      });
    }
    edgesById.set(resource.id, dependsOn);
    // A delete-first replace deletes the retired instances, and a create-first
    // replace retires the resource.
    if (replaced && order === "delete-first") {
      retiredEdgesById.delete(resource.id);
    }
    if (replaced && order === "create-first") {
      retiredEdgesById.set(resource.id, [
        ...retiredEdges(stateNode),
        ...(stateNode?.dependsOn ?? dependsOn),
      ]);
    }

    // A resource deleted in a cascade is created again, so a diff of an
    // update does not apply to it.
    const cascadeOnly = replacedDependency && !replaceFields;
    if (cascadeOnly && stateNode && renewed.has(replacedDependency)) {
      assertChangeAllowed(
        resource.id,
        resource.rejectChange,
        stateNode.params,
        params,
        { replace: true },
        undefined,
        resource.schema,
      );
    }
    const placeholder =
      cycle?.placeholders.includes(resource) &&
      (action.decision === "create" ||
        action.decision === "drift-recreate" ||
        recovers);
    const decision = cascadeOnly ? "replace" : action.decision;
    return {
      id: resource.id,
      type: resource.type,
      decision,
      ...(detected.ignoredDrift ? { ignoredDrift: detected.ignoredDrift } : {}),
      ...("diff" in action && !cascadeOnly
        ? { diff: action.diff, changes: action.changes }
        : {}),
      ...(replaceFields ? { replaceFields } : {}),
      ...(replaced ? { replaceOrder: order } : {}),
      ...(replacedDependency ? { replacedDependency } : {}),
      ...(brokenDependents.length > 0 ? { brokenDependents } : {}),
      ...(rotates.length > 0 ? { rotates } : {}),
      ...(cycle
        ? {
            cycle: cycle.members
              .filter((member) => member !== resource)
              .map((member) => member.id),
          }
        : {}),
      ...(placeholder ? { placeholder: true as const } : {}),
      ...(recovers && !cascadeOnly ? { mayTakeOver: true as const } : {}),
      ...(deploymentId && stateNode && !isCreatingRecord(stateNode)
        ? { instanceHash: instanceHash(deploymentId, resource, stateNode) }
        : {}),
      params,
      dependsOn,
    };
  };

  // The resources planned so far, by ID, each with its cycle.
  const planned = new Map<
    string,
    { resource: BaseResource; cycle: DeployUnit | undefined }
  >();

  // The resources that deploy changes after it has applied them, so that a
  // resource planned before can have read an output from before the change.
  // A `replace` can change every output, and an `update` only those that
  // `onlyReplaceChanges` does not accept.
  const changedLater = new Map<string, "update" | "replace">();
  // Plans a kept resource again, with the outputs as they are now. The first
  // plan read it for drift and for the credentials that it rotates. The node
  // has the decision of the second plan if that is a replace. Otherwise a
  // resource with drift keeps its decision. In both cases, the diff has the
  // drift and the new changes.
  const planAgain = async (id: string) => {
    const { resource, cycle } = planned.get(id)!;
    const first = nodeById.get(id)!;
    const { output } = resource;
    const again = await planResource(resource, cycle, false);
    if (again.decision === "noop") {
      resource.setOutput(output);
      return;
    }
    const keeps = keepsResource(again.decision);
    changedLater.set(id, keeps ? "update" : "replace");
    const rotates = [
      ...new Set([...(first.rotates ?? []), ...(again.rotates ?? [])]),
    ];
    if (first.rotates) {
      resource.setOutput({
        ...resource.output,
        ...Object.fromEntries(
          first.rotates.map((name) => [name, UNKNOWN_AFTER_APPLY]),
        ),
      });
    }
    nodeById.set(id, {
      ...(first.decision === "drift-update" && first.diff && again.diff
        ? {
            ...(keeps ? first : again),
            params: again.params,
            diff: mergeDiffs(first.diff, again.diff),
            changes: mergeChanges(first.changes, again.changes),
          }
        : again),
      ...(first.ignoredDrift ? { ignoredDrift: first.ignoredDrift } : {}),
      ...(rotates.length > 0 ? { rotates } : {}),
    });
  };

  // Plans what a `repair` node does with a resource that deploy creates or
  // replaces, with the outputs as they are now. The resource read outputs that
  // deploy then changes, so deploy updates or replaces the new instance. A
  // replace deletes that instance, so the node shows it, with `known: false`,
  // also where the first decision was to create the resource.
  const planRepairOfNew = async (id: string) => {
    const { resource, cycle } = planned.get(id)!;
    const first = nodeById.get(id)!;
    const { output } = resource;
    const { unnamed } = await planKnownParams(
      resource,
      state,
      "plan",
      recordedOutputs,
    );
    // `planKnownParams` sets the outputs in the record.
    resource.setOutput(output);
    // A repair keeps the names that the resource got when it was created.
    const names = nameFields(resource).map(({ field }) => field);
    const params = hideSensitive(
      resource,
      fillPhysicalNames(
        unnamed,
        Object.fromEntries(names.map((name) => [name, first.params[name]])),
      ),
    );
    const { changed, replaceFields } = diffParams(
      comparedSchema(resource, first.params, params),
      first.params,
      params,
      { canUpdate: Boolean(resource.update) },
    );
    // `changed` also has each param that is unknown in both plans, such as one
    // that takes the ID of another new resource. Only a param that takes an
    // output that deploy changes later can make the repair act.
    const later = resource
      .getDependencies()
      .filter((dependency) => changedLater.has(dependency.id));
    const contributed = new Set(
      resource.getContributedParams({ from: new Set(later) }),
    );
    const mayChange = (name: string) => {
      if (names.includes(name)) return false;
      if (contributed.has(name)) return true;
      const refs = resource.getOutputRefs({ param: name });
      // `deriveParams` gave the value, and plan cannot tell what it read.
      if (refs.length === 0) return true;
      return refs.some((ref) => {
        const change = changedLater.get(ref.resource.id);
        const item = ref.resource.schema[String(ref.path[0])];
        return (
          change === "replace" ||
          (change === "update" && !(item && onlyReplaceChanges(item)))
        );
      });
    };
    if (!changed.some(mayChange)) return;
    const fields = replaceFields.filter(({ name }) => mayChange(name));
    // Deploy never replaces a source, and refuses a late replace of a
    // placeholder.
    if (
      fields.length === 0 ||
      isCredentialSource(resource) ||
      cycle?.placeholders.includes(resource)
    ) {
      changedLater.set(id, "update");
      return;
    }
    changedLater.set(id, "replace");
    const shown = first.replaceFields ?? [];
    nodeById.set(id, {
      ...first,
      ...(first.decision === "create" || first.decision === "drift-recreate"
        ? { deletes: deletionLoss(classes.get(resource.type), first.params) }
        : {}),
      decision: first.decision === "drift-replace" ? first.decision : "replace",
      replaceOrder: first.replaceOrder ?? replaceOrder(resource, false),
      replaceFields: [
        ...shown,
        ...fields
          .filter(({ name }) => !shown.some((field) => field.name === name))
          .map((field) => ({ ...field, known: false })),
      ],
    });
  };

  // The rotations in the plan that deploy makes only if a replace, which is
  // only possible, happens. If it does not, the next resource that deploy
  // creates again and that takes the credential causes the rotation.
  const uncertainRotations = new Map<
    string,
    { producer: BaseResource; name: string }
  >();

  const checkedSources = new Set<string>();

  // A create takes all the credentials. A drift update can also need the
  // value of a credential, for example after a Worker lost a secret. See
  // `obtainCredentials`. `nodeById` holds the nodes planned so far.
  //
  // The params of `node` hold a marker only for a credential that gets no
  // new value earlier in the deploy. Plan holds no value, as deploy holds
  // none for a credential made in an earlier deploy.
  const planLateRotations = async (
    node: WorkingNode,
    nodeById: Map<string, WorkingNode>,
  ) => {
    const lost =
      node.decision === "drift-update"
        ? lostCredentials.get(node.id)
        : undefined;
    if (keepsResource(node.decision) && !lost) return;
    const consumer = resourceById.get(node.id)!;
    const needed = lost ?? findCredentialMarkers(node.params);
    const definite = Boolean(lost) || renewed.has(node.id);
    const late = [...uncertainRotations.values()].filter(
      ({ producer, name }) =>
        lost
          ? lost.some(
              ({ $credential }) =>
                $credential.resource === producer.id &&
                $credential.name === name,
            )
          : takesCredential(consumer, producer, name),
    );
    for (const { $credential } of needed) {
      const { resource: id, name } = $credential;
      const producer = resourceById.get(id);
      const producerNode = nodeById.get(id);
      if (!producer || !producerNode) continue;
      if (isCredentialSource(producer)) {
        if (
          node.replaceOrder &&
          definite &&
          !checkedSources.has(id) &&
          !dependsOnCreation(producer, renewed)
        ) {
          try {
            await loadSourceValue(producer, producer.output, {
              id,
              executionId,
              app,
              stage,
              ...prefetchedFor(prefetched, producer),
            });
          } catch (error) {
            throw replacementSourceError(node.id, id, error);
          }
          checkedSources.add(id);
        }
        continue;
      }
      if (producerNode.rotates?.includes(name)) continue;
      const rotates = rotatesForWrite({
        consumer,
        operation: lost ? "drift-update" : "create",
        consumerRecord: stateById.get(node.id),
        producer,
        name,
        record: stateById.get(id),
        overrides: identified,
        deploymentId,
        unobtainable: definite ? unobtainable : [],
      });
      if (!rotates) continue;
      producerNode.rotates = [...(producerNode.rotates ?? []), name];
      producer.setOutput({ ...producer.output, [name]: UNKNOWN_AFTER_APPLY });
      late.push({ producer, name });
    }
    for (const { producer, name } of late) {
      const key = credentialKey({ resource: producer.id, name });
      if (definite) uncertainRotations.delete(key);
      else uncertainRotations.set(key, { producer, name });
      // A drift update takes the new version along with earlier consumers.
      // A create already receives the value in its first write.
      for (const [siblingId, sibling] of planned) {
        if (siblingId === node.id && !lost) continue;
        if (!takesCredential(sibling.resource, producer, name)) continue;
        const first = nodeById.get(siblingId)!;
        if (keepsResource(first.decision)) await planAgain(siblingId);
        // Deploy keeps it if its replace turns out not to be needed.
        else if (!renewed.has(siblingId)) changedLater.set(siblingId, "update");
      }
    }
  };

  const nodeInGraph = new Map(graph.nodes.map((node) => [node.id, node]));
  // Planned in the order of deploy's decide nodes, so that a resource that
  // a replace deletes first is planned after the replace.
  const unitOf = new Map<BaseResource, DeployUnit>();
  for (const unit of units) {
    for (const member of unit.members) unitOf.set(member, unit);
  }
  const nodeById = new Map<string, WorkingNode>();
  // A placeholder is first planned with the outputs of the other members in
  // state. When deploy changes a member, it updates the placeholder with the
  // new outputs, so the placeholder is planned again, before the resources
  // outside the cycle that need it. The first plan read it for drift, so the
  // second plan doesn't, and gets the drift from the first node.
  const planFullPlaceholder = async (
    placeholder: BaseResource,
    unit: DeployUnit,
  ) => {
    const first = nodeById.get(placeholder.id)!;
    const drifted = first.decision === "drift-update";
    if (first.decision !== "noop" && first.decision !== "update" && !drifted) {
      return;
    }
    const changed = unit.members.some(
      (member) =>
        member !== placeholder && nodeById.get(member.id)!.decision !== "noop",
    );
    if (!changed) return;
    const again = await planResource(placeholder, unit, false);
    const mayDisappear =
      again.decision === "noop" ||
      (again.decision === "update" &&
        Object.values(again.diff!)
          .flatMap((fields) => Object.keys(fields))
          .every((name) => containsUnknownAfterApply(again.params[name])));
    nodeById.set(placeholder.id, {
      ...again,
      ...(mayDisappear && first.ignoredDrift
        ? { ignoredDrift: first.ignoredDrift }
        : {}),
      ...(drifted && keepsResource(again.decision)
        ? {
            decision: "drift-update",
            changes: mergeChanges(first.changes, again.changes),
            diff: again.diff ? mergeDiffs(first.diff!, again.diff) : first.diff,
          }
        : {}),
      ...(first.rotates || again.rotates
        ? {
            rotates: [
              ...new Set([...(first.rotates ?? []), ...(again.rotates ?? [])]),
            ],
          }
        : {}),
    });
  };
  for (const graphNode of graph.nodes) {
    if (graphNode.kind === "repair") {
      // Deploy decides the resource again if a refresh changed a resource
      // that it depends on.
      const { resourceId, reads } = graphNode;
      const changed = reads!.some((id) =>
        changedLater.has(nodeInGraph.get(id)!.resourceId),
      );
      if (!changed) continue;
      if (keepsResource(nodeById.get(resourceId)!.decision)) {
        await planAgain(resourceId);
      } else {
        await planRepairOfNew(resourceId);
      }
      continue;
    }
    if (graphNode.kind !== "decide" && graphNode.kind !== "full-decide") {
      continue;
    }
    const resource = resourceById.get(graphNode.resourceId)!;
    const unit = unitOf.get(resource)!;
    const cycle = isCycle(unit) ? unit : undefined;
    if (graphNode.kind === "full-decide") {
      await planFullPlaceholder(resource, unit);
      continue;
    }
    const node = await planResource(resource, cycle);
    nodeById.set(resource.id, node);
    planned.set(resource.id, { resource, cycle });
    await planLateRotations(node, nodeById);
  }
  // The records whose retired instances deploy deletes with the record, in a
  // delete-first replace or a cascade, and not at the end of the deploy.
  const deletedWithRecord = new Set<string>();
  for (const unit of units) {
    for (const member of unit.members) {
      const node = nodeById.get(member.id)!;
      if (node.replaceOrder === "delete-first") {
        deletedWithRecord.add(node.id);
        nodes.push(...retiredNodes(stateById.get(node.id)));
      }
      nodes.push(node);
    }
  }
  throwIfUnobtainable(unobtainable, identified);

  const inCode = new Set(resourceById.keys());
  const { swept, edgesById: sweptEdges } = sweptRecords(stateNodes, inCode);
  const steps = sweepSteps(swept, classes, sweptEdges, new Set());
  for (const { node, orphan, Resource } of steps) {
    if (orphan && Resource) assertOrphanDeleteAllowed(classes, node);
  }
  // The retired instances and the orphans, in the order of the sweep. The
  // orphans that the sweep keeps only because another one depends on them
  // come after them.
  const plannedOrphans = new Set<string>();
  const pushOrphan = (stateNode: StateNode, swept: boolean) => {
    plannedOrphans.add(stateNode.id);
    // A delete-first replace deletes the orphans in its cascade before the
    // sweep runs, also one that the sweep would keep.
    const deleted = swept || cascaded.has(stateNode.id);
    nodes.push({
      id: stateNode.id,
      type: stateNode.type,
      decision: deleted ? "delete-orphan" : "keep-orphan",
      params: stateNode.params,
      dependsOn: stateNode.dependsOn ?? [],
    });
  };
  for (const { node, orphan, Resource } of steps) {
    if (Resource && !deletedWithRecord.has(node.id)) {
      // The record of a resource that takes back the key of a retired
      // instance stops listing that instance.
      const resource = resourceById.get(node.id);
      const listed = resource
        ? otherInstances(resource, nodeById.get(node.id)!.params, node.retired)
        : node.retired;
      nodes.push(
        ...retiredNodes(node).filter(({ retiredIndex }) =>
          listed?.includes(node.retired![retiredIndex!]!),
        ),
      );
    }
    if (orphan) pushOrphan(node, Boolean(Resource));
  }
  for (const stateNode of stateNodes) {
    if (!inCode.has(stateNode.id) && !plannedOrphans.has(stateNode.id)) {
      pushOrphan(stateNode, false);
    }
  }

  // Repairs and credential rotations still need the original params. Hide
  // them only after the last decision, including for retired instances.
  const urls = publicUrlsById(stateNodes);
  return {
    createdAt: new Date().toISOString(),
    ...(Object.keys(urls).length ? { urls } : {}),
    nodes: nodes.map(({ params, ...node }) => {
      const schema =
        resourceById.get(node.id)?.schema ??
        classes.get(node.type as ResourceType)?.schema;
      const record = stateById.get(node.id);
      const live = resourceById.get(node.id);
      const Resource = record
        ? resolveRecordClass(classes, record)
        : classes.get(node.type as ResourceType);
      const replaces =
        node.decision === "replace" || node.decision === "drift-replace";
      const removes =
        replaces ||
        node.decision === "delete-retired" ||
        node.decision === "delete-orphan";
      // `params` are those of the new copy in a replace, and otherwise those
      // of the copy that deploy deletes.
      const loss = () => {
        if (!record) return deletionLoss(Resource, params);
        const retired =
          node.retiredIndex === undefined
            ? undefined
            : record.retired?.[node.retiredIndex];
        return copyLoss(Resource, record, retired);
      };
      const group = live ? live.group : record?.group;
      const fields = Object.keys(schema ?? {});
      const order = (field: string) => fields.indexOf(field.split(".")[0]!);
      return {
        ...node,
        ...(removes && node.deletes === undefined ? { deletes: loss() } : {}),
        ...(group ? { group: { type: group.type, id: group.id } } : {}),
        changes: (node.changes ?? []).sort(
          (a, b) => order(a.field) - order(b.field),
        ),
        ...(schema ? { params: displayParams(schema, params) } : {}),
      };
    }),
  };
}

/** A `delete-retired` node for each retired instance that `node` lists. */
function retiredNodes(node: StateNode | undefined): WorkingNode[] {
  return (node?.retired ?? []).map((instance, index) => ({
    id: node!.id,
    type: node!.type,
    decision: "delete-retired",
    retiredIndex: index,
    retiredAt: instance.retiredAt,
    params: instance.params,
    dependsOn: instance.dependsOn,
  }));
}

/**
 * Returns the resources of a unit in order. For a cycle, it first loads the
 * output of every member from state, as a member can depend on a member
 * that comes after it.
 */
export async function loadUnit(
  unit: DeployUnit,
  state: { get(id: string): Promise<StateNode | undefined> },
): Promise<BaseResource[]> {
  if (isCycle(unit)) {
    for (const member of unit.members) await loadOutput(member, state);
  }
  return unit.members;
}

/**
 * Loads the resource's output from its state record, and returns the
 * record. Throws if the record has a different type.
 */
async function loadOutput(
  resource: BaseResource,
  state: { get(id: string): Promise<StateNode | undefined> },
): Promise<StateNode | undefined> {
  const stateNode = await state.get(resource.id);
  assertSameType(resource, stateNode);
  // A "creating" record holds no outputs, so dependents plan against unknown
  // outputs, as for a resource with no record.
  if (stateNode && !isCreatingRecord(stateNode)) {
    setRecordedOutput(
      resource,
      stateNode.needsRead
        ? unreadOutputs(resource, stateNode)
        : stateNode.output,
    );
  }
  return stateNode;
}

/**
 * The outputs of a resource after an update with `params`, as far as plan
 * knows them. `current` holds its outputs before the update. An output that
 * only a replace changes keeps its value. Any other output is unknown, as the
 * provider can change it in any update. This includes a param: the output is
 * what the provider returns for it, which can differ from what deploy sent,
 * for example in the case of its letters.
 */
function outputsAfterUpdate(
  resource: BaseResource,
  current: Record<string, unknown>,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(resource.schema).map(([name, item]) => {
      if (item.propertyType === "credential" || onlyReplaceChanges(item)) {
        return [name, current[name] ?? params[name]];
      }
      // Without a read, the output of a param is the value that was sent.
      if (
        item.propertyType === "param" &&
        !resource.read &&
        params[name] !== undefined
      ) {
        return [name, params[name]];
      }
      return [name, UNKNOWN_AFTER_APPLY];
    }),
  );
}

/**
 * The outputs of a resource that deploy creates again because it is gone, as
 * far as plan knows them. It keeps its physical names. A param that only a
 * replace changes keeps the value that deploy sends, and so does every param
 * of a type with no read. Any other output is unknown, as is the version of
 * each credential.
 */
function outputsAfterRecreate(
  resource: BaseResource,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(resource.schema).map(([name, item]) => [
      name,
      item.propertyType === "param" &&
      (!resource.read || onlyReplaceChanges(item))
        ? params[name]
        : UNKNOWN_AFTER_APPLY,
    ]),
  );
}

/**
 * The outputs in the record of `node`, whose last create or update was not
 * read back. The params that were sent, the key and the credentials are
 * known. Every other output is unknown.
 */
function unreadOutputs(
  resource: BaseResource,
  node: StateNode,
): Record<string, unknown> {
  const unknown = Object.entries(resource.schema).filter(
    ([name, item]) =>
      node.output[name] === undefined ||
      (item.propertyType === "computed" &&
        !item.primaryKey &&
        !isCredentialMarker(node.output[name])),
  );
  return {
    ...node.output,
    ...Object.fromEntries(unknown.map(([name]) => [name, UNKNOWN_AFTER_APPLY])),
  };
}

/**
 * Loads the resource's outputs from state, then returns and checks the
 * params that plan knows. Throws if the state record has a different type.
 * Outputs in state stand in for the outputs of dependencies, so the
 * dependencies must be loaded first.
 *
 * A `physicalName` param takes its value from the state record, as in
 * deploy, and so does a ref to it from another of the resource's params.
 * Without a record, deploy generates the name, so it is unknown here.
 * `unnamed` holds the params before the names are filled in.
 */
export async function planKnownParams(
  resource: BaseResource,
  state: { get(id: string): Promise<StateNode | undefined> },
  point: "plan" | "deploy",
  recordedOutputs: RecordedOutputs,
): Promise<{
  stateNode: StateNode | undefined;
  params: Record<string, unknown>;
  unnamed: Record<string, unknown>;
}> {
  assertNoHiddenCredential(resource);
  const stateNode = await loadOutput(resource, state);
  const unnamed = await readPlanParams(resource, { recordedOutputs });
  // A name that deploy generates is filled in by now.
  const params = hideSensitive(
    resource,
    await checkPlannedParams(resource, unnamed, stateNode, point),
  );
  return { stateNode, params, unnamed };
}

/** Run the provider's schema and the app's checks even when another engine
 * chooses the physical name. A missing name stays unknown until deploy. */
export async function checkPlannedParams(
  resource: BaseResource,
  unnamed: Record<string, unknown>,
  stateNode: Pick<StateNode, "params"> | undefined,
  point: "plan" | "deploy",
) {
  const names = nameFields(resource);
  assertNamesNotSupplied(resource, names, unnamed);
  const params = fillPhysicalNames(unnamed, {
    ...unknownNames(resource),
    ...recordedNames(names, stateNode),
  });
  await validateParams(resource, params, point);
  assertNoReplaceOnlyCredential(resource, params);
  return params;
}
