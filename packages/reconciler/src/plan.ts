import {
  UNKNOWN_AFTER_APPLY,
  containsUnknownAfterApply,
  diffParams,
  paramChanges,
  sameValue,
  type ParamChange,
  type ResourceGroupId,
  forcesReplacement,
  type BaseResource,
  type Deletes,
  type ParamReplaceField,
  type ParamsDiffDisplay,
  type RejectChange,
  type RejectChangeContext,
  type ReplaceField,
  type Schema,
  withDefaults,
} from "@notation/resource";
import {
  isCreatingRecord,
  type RetiredInstance,
  type StateNode,
} from "@notation/state";
import { isLaggingRead } from "./read-lag";
import {
  comparedSchema,
  maskMarkers,
  messageScrubber,
  revealForCheck,
} from "./sensitive";
import type { ReplaceOrder } from "./events";
import type { ReplaceOverride } from "./overrides";
import { resolveRecordClass, type ResourceRegistry } from "./resource-registry";

export {
  UNKNOWN_AFTER_APPLY,
  type ReplaceField,
  type UnknownAfterApply,
} from "@notation/resource";

export type PlanDecision =
  | "create"
  | "update"
  | "replace"
  | "drift-update"
  | "drift-replace"
  | "drift-recreate"
  | "delete-orphan"
  | "keep-orphan"
  | "delete-retired"
  | "noop";

/** Whether the decision leaves the resource in place, and so its credentials. */
export function keepsResource(decision: PlanDecision): boolean {
  return (
    decision === "noop" ||
    decision === "update" ||
    decision === "drift-update" ||
    decision === "keep-orphan"
  );
}

export type PlanDiff = ParamsDiffDisplay;

/** Evaluate the class against the copy being removed, before hiding sensitive params. */
export function deletionLoss(
  Resource:
    { readonly type: string; readonly deletes: Deletes<any> } | undefined,
  deletedParams: Record<string, unknown>,
): string | false {
  if (!Resource) return "data (if any)";
  const { deletes } = Resource;
  const loss =
    typeof deletes === "function"
      ? deletes(maskMarkers(deletedParams))
      : deletes;
  if (loss !== false && (typeof loss !== "string" || !loss.trim())) {
    const problem =
      deletes === undefined ? "has no deletes" : "has an invalid deletes value";
    throw new Error(
      `The resource class ${Resource.type} ${problem}. Set it to the name of the data that a delete loses, such as "messages", or to false.`,
    );
  }
  return loss;
}

/**
 * What deleting a saved copy loses. An update that was interrupted can have
 * given the copy data that its saved params don't show, such as a new Durable
 * Object class of a Worker.
 */
export function copyLoss(
  Resource: Parameters<typeof deletionLoss>[0],
  node: StateNode,
  retired?: RetiredInstance,
): string | false {
  const loss = deletionLoss(Resource, (retired ?? node).params);
  if (loss || !Resource) return loss;
  const mayLose = possibleLoss(node, retired);
  if (mayLose !== undefined) return mayLose;
  return typeof Resource.deletes === "function" ? "data (if any)" : false;
}

/**
 * What an unfinished update can have added to a copy. `undefined` means that
 * v0.40 wrote the record, which kept only the fields of such an update.
 */
function possibleLoss(
  node: StateNode,
  retired?: RetiredInstance,
): string | false | undefined {
  if (retired) return retired.mayLose;
  return node.pendingUpdate ? node.pendingUpdate.deletes : false;
}

/** The `deletes` to record before an update of `node` that sends `params`. */
export function pendingLoss(
  Resource: Parameters<typeof deletionLoss>[0],
  node: StateNode,
  params: Record<string, unknown>,
): { deletes?: string | false } {
  const deletes = deletionLoss(Resource, params) || possibleLoss(node);
  return deletes === undefined ? {} : { deletes };
}

/** The `mayLose` of a copy that a replacement retires. */
export function retiredLoss(node: StateNode): { mayLose?: string | false } {
  const mayLose = possibleLoss(node);
  return mayLose === undefined ? {} : { mayLose };
}

export type PlanNode = {
  /** What deleting this copy loses. Absent when the plan keeps it. */
  deletes?: string | false;
  /** Fields that still read as their value before a recent update. */
  ignoredDrift?: string[];
  id: string;
  type: string;
  decision: PlanDecision;
  diff?: PlanDiff;
  group?: ResourceGroupId;
  changes?: ParamChange[];
  /**
   * Set with the decisions `replace` and `drift-replace`: why deploy replaces
   * the resource. If each field has `known: false`, deploy may find that it
   * need not. This can also be a resource that does not exist yet, or that is
   * gone: deploy creates it, and may then replace it in the same deploy,
   * because an output that it read changed.
   */
  replaceFields?: ReplaceField[];
  /**
   * Set with the decisions `replace` and `drift-replace`: whether deploy
   * creates the replacement before it deletes the resource, or deletes the
   * resource first. A resource with a `physicalName` param creates first,
   * unless deploy deletes it because it blocks the delete of a dependency,
   * as `replacedDependency` says.
   */
  replaceOrder?: ReplaceOrder;
  /**
   * Set with the decision `delete-retired`, for an instance of the resource
   * that an earlier create-first replace retired: when that replace started.
   * The node has the ID of the resource, and the params and edges of the
   * instance. Deploy deletes it in the sweep at the end of the deploy, or
   * with the resource when it replaces the resource delete-first.
   */
  retiredAt?: string;
  /**
   * Set with the decision `delete-retired`: the position of the instance in
   * its record's list of retired instances, oldest first. With `id`, it
   * names the instance.
   */
  retiredIndex?: number;
  /**
   * Set when deploy deletes this resource before it replaces a resource this
   * one depends on, directly or through other deleted resources, because
   * this resource blocks that delete. Deploy then creates it again, so it is
   * replaced too. The ID of the replaced resource, as in the delete event's
   * `replacedDependency`.
   */
  replacedDependency?: string;
  /**
   * Set when deploy replaces the resource delete-first and passes
   * dependents to its delete (`deleteTakesDependents`): the IDs of the
   * declared resources whose records depend on it and that deploy does not
   * delete first. The delete
   * can break their references to it, which stay broken until deploy updates
   * each of them.
   */
  brokenDependents?: string[];
  /**
   * Set when credentials of the resource get a new value: the names of the
   * credentials. Deploy rotates a credential that a resource needs, and
   * sets one that `--credential` names. It updates every resource that
   * takes one of them.
   */
  rotates?: string[];
  /**
   * Set when the resource is in a dependency cycle: the IDs of the other
   * resources in the cycle.
   */
  cycle?: string[];
  /**
   * Set when deploy creates the resource first without its contributions,
   * and updates it with them once the rest of its cycle exists.
   */
  placeholder?: true;
  /**
   * Set for a resource that has a "creating" record. An earlier deploy did
   * not finish the create, so if the resource exists, deploy takes it over.
   * The decision is `create`, or `replace` if deploy then replaces the
   * resource that it took over. If the resource does not exist, deploy only
   * creates it.
   */
  mayTakeOver?: true;
  /**
   * The hash for `--replace <id>@<instance hash>` and
   * `--credential <id>.<credential>@<instance hash>`. Set for a resource in
   * code that has a record.
   */
  instanceHash?: string;
  /** Omitted when the class of a resource in state could not be loaded. */
  params?: Record<string, unknown>;
  dependsOn: string[];
};

export type Plan = {
  createdAt: string;
  nodes: PlanNode[];
  urls?: Record<string, string[]>;
};

export type DriftRead =
  | {
      kind: "present";
      readAt?: number;
      output: Record<string, unknown>;
      /** The fields of the read that failed their validator. */
      invalidFields: string[];
    }
  | { kind: "absent" };

export type ResourceAction = Action & { ignoredDrift?: string[] };

type Action =
  | { decision: "create" }
  | { decision: "noop" }
  | { decision: "drift-recreate" }
  | {
      decision: "update";
      patch: Record<string, unknown>;
      diff: PlanDiff;
      changes: ParamChange[];
    }
  | {
      decision: "drift-update";
      patch: Record<string, unknown>;
      diff: PlanDiff;
      changes: ParamChange[];
      /**
       * The read of the remote, which the update compares credentials with:
       * it receives the value of each credential whose marker the read
       * does not hold.
       */
      remote: Record<string, unknown>;
      /**
       * The whole output of the read. The update checks its immutable
       * outputs against these values in place of the record, because a
       * remote that was created again outside notation can hold other values
       * than the record.
       */
      observed: Record<string, unknown>;
    }
  | {
      decision: "replace";
      patch: Record<string, unknown>;
      diff: PlanDiff;
      changes: ParamChange[];
      replaceFields: ReplaceField[];
    }
  | {
      decision: "drift-replace";
      patch: Record<string, unknown>;
      diff: PlanDiff;
      changes: ParamChange[];
      replaceFields: ReplaceField[];
    };

/**
 * Decides what deploy does with the resource. With `replaceOverride`, a resource
 * that has a record is replaced, with the replace field `{ requested: true }`.
 */
export function decideAction(opts: {
  resource: BaseResource;
  stateNode?: StateNode;
  params: Record<string, unknown>;
  replaceOverride?: ReplaceOverride;
  /**
   * Set when `params` leave out contributions, as a placeholder's params
   * do. A change that is not a replace is then not checked with
   * `rejectChange`, which would see the contributions as removed. The full
   * params are checked when they are applied.
   */
  partial?: boolean;
  /**
   * Set when a param that is unknown until apply can still get the value in
   * the record, as no dependency is created again. Plan sets it, and so does
   * deploy's check before any change. A replace that only such params force is
   * then not checked with `rejectChange`. Deploy checks it with the real
   * values before it deletes anything.
   */
  mayKeep?: boolean;
}): ResourceAction {
  const { resource, stateNode, params, replaceOverride, partial, mayKeep } =
    opts;
  // A create that left a "creating" record may or may not have made the
  // resource. Create runs again. It takes the resource over if a `find`, or
  // a read of the key in params, finds it first, or if the provider reports
  // that it already exists. See `createResourceOperation`.
  if (!stateNode || isCreatingRecord(stateNode)) {
    return { decision: "create" };
  }

  const previous = previousParams(stateNode);
  const { patch, diff, replaceFields, changed } = diffParams(
    comparedSchema(resource, previous, params),
    previous,
    params,
    { canUpdate: Boolean(resource.update) },
  );
  // Before `rejectChange`, so that a requested replace that also changes a
  // param fails with the param's own message.
  if (replaceFields.length > 0) {
    assertReplaceAllowed(resource, stateNode.params, params, replaceFields);
  }
  const replace = Boolean(replaceOverride) || replaceFields.length > 0;
  const onlyPossible =
    mayKeep &&
    !replaceOverride &&
    replace &&
    !replaceFields.some(({ known }) => known);
  if (
    !onlyPossible &&
    (resource.untested || !replaceOverride?.overrideLossProtection) &&
    (replace || !partial)
  ) {
    assertChangeAllowed(
      resource.id,
      resource.rejectChange,
      stateNode.params,
      params,
      {
        replace: Boolean(replaceOverride) || replaceFields.length > 0,
        ...(replaceOverride ? { requested: true as const } : {}),
      },
      replaceOverride && !resource.untested
        ? `To replace it, pass --override-loss-protection ${resource.id} with --replace.`
        : undefined,
      resource.schema,
    );
  }

  const changes = paramChanges(
    resource.schema,
    previous,
    params,
    changed,
    "state",
  );
  if (replaceOverride || replaceFields.length > 0) {
    return {
      decision: "replace",
      patch,
      diff,
      changes,
      replaceFields: replaceOverride
        ? [...replaceFields, { requested: true, known: true }]
        : replaceFields,
    };
  }
  if (Object.keys(patch).length > 0) {
    return { decision: "update", patch, diff, changes };
  }

  return { decision: "noop" };
}

/**
 * Decides what plan shows for a resource that has a "creating" record, and
 * whose class can look up what the earlier create made. If that create made
 * the resource, deploy takes it over with the params of the create, and then
 * replaces it if a param that forces a replace has changed since. Such a
 * replace is only possible, as the create may have made nothing.
 *
 * `rejectChange` is not checked, because deploy may have nothing to replace.
 * Deploy checks it before it deletes the resource.
 */
export function decideRecovery(
  resource: BaseResource,
  stateNode: StateNode,
  params: Record<string, unknown>,
): ResourceAction {
  const { patch, diff, replaceFields, changed } = diffParams(
    comparedSchema(resource, stateNode.params, params),
    stateNode.params,
    params,
    { canUpdate: Boolean(resource.update) },
  );
  if (replaceFields.length === 0) return { decision: "create" };
  return {
    decision: "replace",
    patch,
    diff,
    changes: paramChanges(
      resource.schema,
      stateNode.params,
      params,
      changed,
      "state",
    ),
    replaceFields: replaceFields.map((field) => ({ ...field, known: false })),
  };
}

/** The params that the resource can have now, as far as state knows them. */
function previousParams(stateNode: StateNode): Record<string, unknown> {
  // Either side of an interrupted update can be live. Reassert the fields
  // it could have touched, even when the new declaration reverted them.
  const previous = { ...stateNode.params };
  for (const field of stateNode.pendingUpdate?.fields ?? []) {
    previous[field] = UNKNOWN_AFTER_APPLY;
  }
  return previous;
}

/**
 * Returns the names of the params that an update of `resource` can change and
 * that deploy compares, whether or not they are set. Returns none for a class
 * with no update.
 */
export function updatableParams(resource: BaseResource): string[] {
  // With every param unknown before, each one that is compared has changed.
  const { changed, replaceFields } = diffParams(
    resource.schema,
    Object.fromEntries(
      Object.keys(resource.schema).map((name) => [name, UNKNOWN_AFTER_APPLY]),
    ),
    {},
    { canUpdate: Boolean(resource.update) },
  );
  const replacing = new Set(replaceFields.map(({ name }) => name));
  return changed.filter((name) => !replacing.has(name));
}

/**
 * Returns the params with which deploy changes nothing in the resource, if
 * each param that is unknown until apply gets the value in the record.
 * Returns undefined if deploy changes the resource whatever those values are.
 */
export function paramsWithoutChange(
  resource: BaseResource,
  stateNode: StateNode,
  params: Record<string, unknown>,
): Record<string, unknown> | undefined {
  // A param that is unknown only in part is taken from the record whole, as
  // a contribution can leave out or sort the items that are not known yet.
  const settled = Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      containsUnknownAfterApply(value) ? stateNode.params[name] : value,
    ]),
  );
  const { changed } = diffParams(
    comparedSchema(resource, stateNode.params, settled),
    previousParams(stateNode),
    settled,
    { canUpdate: Boolean(resource.update) },
  );
  return changed.length === 0 ? settled : undefined;
}

/**
 * Combines an update that depends on params that are unknown until apply
 * with what deploy does if they turn out not to change, which is to compare
 * the resource with the provider. A replace because of drift is then only
 * possible: deploy makes an update if one of the params does change.
 */
export function withPossibleDrift(
  update: Extract<ResourceAction, { decision: "update" }>,
  drift: ResourceAction,
): ResourceAction {
  if (drift.decision === "noop") return update;
  const merged = withDrift(update, drift);
  if (merged.decision !== "drift-replace") return merged;
  return {
    ...merged,
    replaceFields: merged.replaceFields.map((field) =>
      field.requested ? field : { ...field, known: false },
    ),
  };
}

/**
 * What deploy does for drift, with the changes of `update` added to those
 * that it makes for the drift.
 */
export function withDrift(
  update: Extract<ResourceAction, { decision: "update" }>,
  drift: ResourceAction,
): ResourceAction {
  if (drift.decision !== "drift-update" && drift.decision !== "drift-replace") {
    return drift;
  }
  return {
    ...drift,
    patch: { ...drift.patch, ...update.patch },
    diff: mergeDiffs(drift.diff, update.diff),
    changes: mergeChanges(drift.changes, update.changes),
  };
}

export function mergeChanges(
  first: ParamChange[] = [],
  second: ParamChange[] = [],
) {
  return [
    ...new Map(
      [...first, ...second].map((change) => [change.field, change]),
    ).values(),
  ];
}

/** Both diffs, with the fields of `second` in place of those of `first`. */
export function mergeDiffs(first: PlanDiff, second: PlanDiff): PlanDiff {
  return {
    added: { ...first.added, ...second.added },
    deleted: { ...first.deleted, ...second.deleted },
    updated: { ...first.updated, ...second.updated },
  };
}

/**
 * Throws if a changed param has `rejectReplace`. A value that is unknown
 * until apply is skipped, and checked again at deploy with the real value.
 */
function assertReplaceAllowed(
  resource: BaseResource,
  previous: Record<string, unknown>,
  desired: Record<string, unknown>,
  replaceFields: ParamReplaceField[],
  /** Set when someone changed the params outside deploy, and not the code. */
  { outside = false } = {},
): void {
  for (const { name, known } of replaceFields) {
    const item = resource.schema[name];
    if (!known || item?.propertyType !== "param" || !item.rejectReplace) {
      continue;
    }
    const message = item.rejectReplace(
      revealForCheck(previous[name]),
      revealForCheck(desired[name]),
    );
    const scrub = messageScrubber(resource.schema, previous, desired);
    const reason = outside
      ? `${name} was changed outside deploy. Change it back there, or pass --replace ${resource.id} to replace the resource. `
      : "";
    throw new Error(`${resource.id}: ${reason}${scrub(message)}`);
  }
}

/**
 * Throws the message of `rejectChange`, if it returns one, followed by
 * `hint`.
 */
export function assertChangeAllowed(
  id: string,
  rejectChange: RejectChange<any> | undefined,
  previous: Record<string, unknown>,
  desired: Record<string, unknown> | undefined,
  context: RejectChangeContext,
  hint?: string,
  schema?: Schema,
): void {
  const rejection = rejectChange?.(
    revealForCheck(previous),
    revealForCheck(desired),
    context,
  );
  if (rejection === undefined) return;
  const message = messageScrubber(schema ?? {}, previous, desired)(rejection);
  throw new Error(hint ? `${id}: ${message} ${hint}` : `${id}: ${message}`);
}

/**
 * Throws if the `rejectChange` of the orphan's class rejects its delete. An
 * orphan whose class isn't registered is skipped: the sweep keeps it.
 */
export function assertOrphanDeleteAllowed(
  registry: ResourceRegistry,
  stateNode: StateNode,
): void {
  const Resource = resolveRecordClass(registry, stateNode);
  assertChangeAllowed(
    stateNode.id,
    Resource?.rejectChange,
    stateNode.params,
    undefined,
    { replace: false },
    undefined,
    Resource?.schema,
  );
}

/**
 * Upgrades a noop decision with a read of the remote. Callers reach this only
 * after decideAction returned noop, so a state node exists and the desired
 * params match it: the remote is the only remaining source of difference.
 */
export function decideDriftAction(opts: {
  resource: BaseResource;
  params: Record<string, unknown>;
  driftRead: DriftRead;
  recentUpdates?: StateNode["recentUpdates"];
  /**
   * Set when plan decides what deploy does if params that are unknown until
   * apply turn out not to change. A replace is then only possible, and isn't
   * checked with `rejectReplace`. Deploy checks it once it knows the values.
   */
  onlyPossible?: boolean;
}): ResourceAction {
  const { resource, params, driftRead, onlyPossible } = opts;
  if (driftRead.kind === "absent") {
    return { decision: "drift-recreate" };
  }

  const canUpdate = Boolean(resource.update);
  // The read has already warned about each invalid field, so the fields
  // that drift can't trust are dropped here without another warning.
  const skip = new Set(
    driftRead.invalidFields.filter((name) =>
      distrustsInvalidValue(resource, name),
    ),
  );
  const output = Object.fromEntries(
    Object.entries(driftRead.output).filter(([name]) => !skip.has(name)),
  );
  // The defaults fill the params before `pick`, so that a field that the
  // read returns is compared with the default when config leaves it unset.
  const schema = comparedSchema(resource, output, params);
  const desired = withDefaults(schema, params);
  const ignored: string[] = [];
  if (opts.recentUpdates && driftRead.readAt !== undefined) {
    for (const [field, entry] of Object.entries(opts.recentUpdates)) {
      if (
        output[field] !== undefined &&
        desired[field] !== undefined &&
        !driftRead.invalidFields.includes(field) &&
        !containsUnknownAfterApply(desired[field]) &&
        !sameValue(output[field], desired[field]) &&
        isLaggingRead(resource, field, output[field], entry, driftRead.readAt)
      ) {
        ignored.push(field);
        delete output[field];
      }
    }
  }
  const lag = ignored.length ? { ignoredDrift: ignored } : {};
  const remote = pick(output, desired);
  const { patch, diff, replaceFields, changed } = diffParams(
    schema,
    remote,
    pick(desired, output),
    { canUpdate },
  );

  const changes = paramChanges(
    resource.schema,
    remote,
    desired,
    changed,
    "cloud",
  );
  if (replaceFields.length > 0) {
    if (resource.untested) {
      throw new Error(`${resource.id}: Cannot replace an untested resource.`);
    }
    if (!onlyPossible) {
      assertReplaceAllowed(resource, remote, desired, replaceFields, {
        outside: true,
      });
    }
    return {
      decision: "drift-replace",
      patch,
      diff,
      changes,
      replaceFields,
      ...lag,
    };
  }
  if (Object.keys(patch).length > 0) {
    return {
      decision: "drift-update",
      ...lag,
      patch,
      diff,
      changes,
      remote,
      // A field that failed its validator falls back to the record.
      observed: Object.fromEntries(
        Object.entries(driftRead.output).filter(
          ([name]) => !driftRead.invalidFields.includes(name),
        ),
      ),
    };
  }

  return { decision: "noop", ...lag };
}

/**
 * Returns true if deploy may update a resource although the read before the
 * update failed. An earlier update that stopped halfway can leave a resource
 * that the provider can't read, and only another update repairs it.
 */
export function mayUpdateUnread(stateNode: StateNode): boolean {
  return stateNode.pendingUpdate !== undefined;
}

function omitFromDiff(diff: PlanDiff, names: string[]): PlanDiff {
  const omit = (values: Record<string, unknown> = {}) =>
    Object.fromEntries(
      Object.entries(values).filter(([name]) => !names.includes(name)),
    );
  return {
    added: omit(diff.added),
    deleted: omit(diff.deleted),
    updated: omit(diff.updated),
  } as PlanDiff;
}

/**
 * Adds what a read of the remote shows to an update that is sure to happen:
 * the params that someone changed outside deploy, which the update sets back,
 * with their live values. A param that only a replace can change is left to
 * the next deploy, as the update doesn't touch it. `driftRead` is a read with
 * the recorded params, so that a credential that changed in code isn't taken
 * for one that the remote already has.
 */
export function withUndoneDrift(
  update: Extract<ResourceAction, { decision: "update" }>,
  opts: {
    resource: BaseResource;
    stateNode: StateNode;
    params: Record<string, unknown>;
    driftRead: DriftRead;
  },
): ResourceAction {
  const { resource, stateNode, params, driftRead } = opts;
  if (driftRead.kind === "absent") return { decision: "drift-recreate" };
  const drift = decideDriftAction({
    resource,
    params,
    driftRead: {
      ...driftRead,
      output: Object.fromEntries(
        Object.entries(driftRead.output).filter(([name]) => {
          const item = resource.schema[name];
          return !item || !forcesReplacement(item);
        }),
      ),
    },
    recentUpdates: stateNode.recentUpdates,
  });
  const lag = drift.ignoredDrift ? { ignoredDrift: drift.ignoredDrift } : {};
  if (drift.decision !== "drift-update") return { ...update, ...lag };

  const recorded = withDefaults(resource.schema, stateNode.params);
  const pending = stateNode.pendingUpdate?.fields ?? [];
  // A param that changed in code differs from the remote anyway. Someone
  // changed it outside deploy only if the remote differs from the record too.
  const isUndone = (name: string) =>
    !pending.includes(name) &&
    (!(name in update.patch) ||
      !sameValue(drift.remote[name], recorded[name] ?? null));
  const keep = <T>(values: Record<string, T> = {}) =>
    Object.fromEntries(
      Object.entries(values).filter(([name]) => isUndone(name)),
    );
  const patch = keep(drift.patch);
  if (Object.keys(patch).length === 0) return { ...update, ...lag };
  return {
    ...drift,
    patch: { ...update.patch, ...patch },
    diff: mergeDiffs(omitFromDiff(update.diff, Object.keys(patch)), {
      added: keep(drift.diff.added),
      deleted: keep(drift.diff.deleted),
      updated: keep(drift.diff.updated),
    }),
    changes: mergeChanges(
      update.changes,
      // The field of a change can be a path, such as `Tags.team`.
      drift.changes.filter(({ field }) => isUndone(field.split(/[.[]/)[0]!)),
    ),
    remote: keep(drift.remote),
  };
}

/**
 * Returns true when a read value of `name` that fails its validator must not
 * be compared with the params. Such a value may be the provider's fault, or a
 * schema's. A difference that would replace the resource over it could
 * destroy a resource that is fine. A field that deploy can update is still
 * compared: updating it to the params is safe.
 */
export function distrustsInvalidValue(
  resource: BaseResource,
  name: string,
): boolean {
  const item = resource.schema[name];
  return Boolean(item) && (!resource.update || forcesReplacement(item!));
}

/**
 * Keeps the fields of `values` that `other` also has, where `null` counts as
 * a value. Drift compares only fields present on both sides: a read need not
 * return every param, and the remote reports defaults for params left unset
 * that the schema does not declare. Neither is drift, and comparing them
 * would plan the same drift on every deploy, and replace the resource if the
 * field is immutable or a key.
 */
function pick(
  values: Record<string, unknown>,
  other: Record<string, unknown>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && other[key] !== undefined) picked[key] = value;
  }
  return picked;
}

/**
 * The resource's edges as state records them. Sorted and deduplicated, so a
 * resource whose edges have not changed compares equal to its record.
 */
export function getDependencyIds(
  resource: BaseResource,
  dependencies = resource.getDependencies(),
): string[] {
  const ids = dependencies.map((dependency) => dependency.id);
  return [...new Set(ids)].sort();
}

/**
 * The edges a state record holds. A record written before edges were
 * recorded has none, and takes the edges in code when it is still declared.
 */
export function recordedEdges(
  node: StateNode,
  resourceById: Map<string, BaseResource>,
): string[] {
  if (node.dependsOn) return possibleEdges(node);
  const resource = resourceById.get(node.id);
  return resource ? getDependencyIds(resource) : [];
}

export function possibleEdges(node: StateNode): string[] {
  return node.pendingUpdate
    ? [
        ...new Set([
          ...(node.dependsOn ?? []),
          ...node.pendingUpdate.dependsOn,
        ]),
      ].sort()
    : (node.dependsOn ?? []);
}

/** The edges of the retired instances that a state record lists. */
export function retiredEdges(node: StateNode | undefined): string[] {
  return (node?.retired ?? []).flatMap((instance) => instance.dependsOn);
}

export function hasSameEdges(
  stateNode: StateNode,
  dependsOn: string[],
): boolean {
  const recorded = stateNode.dependsOn;
  return (
    recorded !== undefined &&
    recorded.length === dependsOn.length &&
    recorded.every((id, index) => id === dependsOn[index])
  );
}
