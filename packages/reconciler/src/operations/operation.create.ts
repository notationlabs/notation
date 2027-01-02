import { eventContext } from "../events";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  SchemaStructureError,
  assertComputedFields,
  assertRequiredOutputs,
  changedKeys,
  credentialMarker,
  credentialNames,
  findCredentialMarkers,
  diffParams,
  hideSensitive,
  isSensitiveMarker,
  revealSensitive,
  withDefaults,
  validateValues,
  type AnswerRequest,
  type CreateAnswer,
  type CreateRequest,
  type BaseResource,
  type DurableObject,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  isCreatingRecord,
  type RetiredInstance,
  type StateNode,
} from "@notation/state";
import { WorkflowEffectError, type EffectLookup } from "@notation/durable";
import { scrubSecretValues } from "@notation/utils";
import { DeploymentHoldLostError } from "../durable/deployment-hold";
import { pendingLoss } from "../plan";
import {
  type CreateResourceParams,
  type PersistedResourceState,
  type PersistStage,
  type ResourceAnswerer,
  type StepRunner,
  callProvider,
  emitLifecycleEvent,
  emitErrorEvent,
  operationScrubber,
  toPersistedState,
} from "./operation.types";
import {
  DEFAULT_MAX_OPERATION_ATTEMPTS,
  PendingAttemptsExhaustedError,
  appliedSentVersions,
  markSentVersions,
  retryPending,
  runPendingOperation,
  reportWait,
} from "./operation.pending";
import {
  findResourceKey,
  readRemoteOperation,
  readResourceOperation,
} from "./operation.read";
import { recordMutation } from "./deferred-checks";
import { distrustsInvalidValue } from "../plan";
import {
  comparedSchema,
  recordedConfig,
  revealForCall,
  scrubCallError,
} from "../sensitive";
import {
  addCredentialMarkers,
  getSentVersions,
  holdCreated,
  recordSecretStrings,
  revealCredentials,
  withSentVersions,
} from "../credentials";

/** How long @notation/durable waits before it looks up a create with an unknown outcome again. */
const CREATE_LOOKUP_RETRY_MS = 1_000;

/**
 * The most attempts one create attempt's effect may end unknown. It is
 * capped below `maxOperationAttempts`, because the pending loop runs up to
 * that many create attempts, and each would otherwise multiply it.
 */
const MAX_CREATE_LOOKUP_ATTEMPTS = 10;

/** The wait between reads of a new resource whose class sets `readLagsCreate`. */
export const READ_AFTER_CREATE_RETRY_MS = 2_000;

/**
 * Creates the resource and records it. Before the create, it writes a
 * "creating" record, so that a later deploy can tell that this one tried.
 *
 * A resource that already exists is taken over: it is read and recorded with
 * the params the read returned. The result has `tookOver: true`, and the
 * caller compares the record with the desired params, as for any recorded
 * resource. A takeover happens in these cases:
 * 1. `find` finds the resource. This runs before every create of a class
 *    with `find`, so that a resource whose key the provider assigns is not
 *    made a second time.
 * 2. The create starts from a "creating" record, and a read of the key in
 *    params finds the resource. This runs for a class with no `find`, whose
 *    key is made only of params and that has `read`. This is the same rule
 *    as the create effect's lookup. An earlier create may have made the
 *    resource and stopped before it recorded it, and some providers refuse
 *    to create over an existing resource with an error that is not "already
 *    exists".
 * 3. The create attempt's outcome was unknown, and its lookup found the
 *    resource.
 * 4. The provider reports that the resource already exists.
 *
 * Two rules limit a takeover:
 * 1. The create of a replacement refuses an existing resource that has the
 *    key of the resource it replaces. See `refuseReplaced`.
 * 2. A resource whose key the provider assigns is taken over only through
 *    `find`, which matches on a unique attribute. See `existingKey`.
 *
 * When create fails and its outcome is not unknown, the record that this
 * create started from is written back, with the retired instances it
 * listed, or the record is cleared if it started from none. When the
 * resource exists and deploy cannot take it over, the create of a replacement writes back the
 * record of the replaced resource instead. An unknown outcome keeps the
 * "creating" record. A create that is still pending after its last attempt
 * has an unknown outcome when that attempt carried a callback context,
 * because the provider's call had then applied. See `appliedPendingError`.
 */
export async function* createResourceOperation(
  step: StepRunner,
  params: CreateResourceParams,
): AsyncGenerator<unknown, { tookOver: boolean }, unknown> {
  yield* emitLifecycleEvent(params, "create", "start");

  if (params.dryRun) {
    yield* emitLifecycleEvent(params, "create", "dry-run");
    return { tookOver: false };
  }

  const { resource, resourceParams } = params;
  try {
    const prior = params.prior;
    // A later execution can declare a different key under the same id.
    // Only absence at the old key lets the new create supersede the attempt.
    if (isCreatingRecord(prior)) {
      const original = {
        ...params,
        resourceParams: prior.params,
        dependsOn: prior.dependsOn ?? params.dependsOn,
      };
      if (resource.find) {
        const key = yield* step.run("create:find", () =>
          findResourceKey(resource, prior.params),
        );
        if (key) {
          yield* refuseReplaced(original, key);
          return yield* takeOver(step, original, key, undefined, prior);
        }
      } else if (readsKeyFromParams(resource)) {
        if (yield* existsAtParamsKey(step, resource, original)) {
          yield* refuseReplaced(original, {});
          return yield* takeOver(step, original, {}, undefined, prior);
        }
      } else if (
        changedKeys(
          resource.keyOf(prior.params),
          resource.keyOf(resourceParams),
        ).length
      ) {
        throw new Error(
          `Cannot change the key of ${resource.id}: its unfinished create cannot be looked up.`,
        );
      } else {
        // Without a find, and with a key that the provider assigns or no
        // read, the earlier create may have made a resource that nothing
        // here can find.
        yield* emitCreateRepeated(params);
      }
    }
    if (
      resource.find &&
      (!isCreatingRecord(prior) ||
        changedKeys(prior.params, resourceParams).length)
    ) {
      const key = yield* step.run(
        isCreatingRecord(prior) ? "create:desired-find" : "create:find",
        () => findResourceKey(resource, resourceParams),
      );
      if (key) {
        yield* refuseReplaced(params, key);
        return yield* takeOver(step, params, key);
      }
    }

    yield* params.persist(creatingRecord(params), "creating");

    let created: CreateAttemptResult;
    const versions = appliedSentVersions();
    try {
      created = yield* retryPending(
        step,
        "create:remote",
        (attempt, context) => createAttempt(step, params, attempt, context),
        params.maxOperationAttempts,
        versions.pending,
        reportWait(params, "create"),
      );
      created = { ...created, sent: versions.sent(created.sent) };
      if (created.repeated) yield* emitCreateRepeated(params);
    } catch (caught) {
      const error = appliedPendingError(resource, caught) ?? caught;
      if (
        resource.requireCreateResult ||
        !ResourceAlreadyExistsError.is(error)
      ) {
        if (!isOutcomeUnknown(error) && !isHoldLost(error)) {
          yield* restoreRecord(params);
        }
        throw error;
      }
      // The provider refused the create, so the create made nothing. When
      // deploy cannot take the existing resource over, no "creating" record
      // is left.
      let key: DurableObject;
      try {
        key = yield* existingKey(step, params, error);
      } catch (failure) {
        if (!isHoldLost(failure)) {
          yield* restoreRecord(params, params.replaces ?? params.prior);
        }
        throw failure;
      }
      yield* refuseReplaced(params, key);
      yield* refuseUnreadable(params);
      return yield* takeOver(step, params, key);
    }

    if (created.lookedUp) {
      const key = created.key ?? {};
      yield* refuseReplaced(params, key, true);
      yield* refuseUnreadable(params);
      return yield* takeOver(step, params, key, created.sent);
    }

    const computedPrimaryKey = created.key;
    const credentials = credentialNames(resource.schema);
    // On a redelivery, the replayed effect returns the versions that the
    // first delivery sent, so the record holds those versions.
    const sentParams = withSentVersions(resourceParams, created.sent);
    // Set on the resource once the read has every output. After a refresh or
    // a repair replaced the resource, other resources can read it meanwhile.
    let output = addCredentialMarkers(resource, {
      ...sentParams,
      ...Object.fromEntries(
        Object.entries(created.credentials ?? {}).map(([name, version]) => [
          name,
          credentialMarker(resource.id, name, version),
        ]),
      ),
    });
    if (computedPrimaryKey) {
      output = { ...computedPrimaryKey, ...output };
    }

    // The create result is checked before the read, because the read uses
    // its key. When a check fails, the resource still exists, so it is
    // recorded with the outputs known at that point.
    let outputsRead = false;
    const record = () =>
      resourceRecord(params, {
        lastOperation: "create",
        params: resource.toState(sentParams),
        output: resource.toState(output),
      });
    // A read needs the whole key, which create may not have returned.
    const unread = () =>
      Boolean(resource.read) &&
      !outputsRead &&
      Object.values(resource.keyOf(output)).every(
        (value) => value !== undefined,
      );
    yield* recordMutation(
      params.persist,
      record,
      [
        async function* () {
          const invalid = created.invalid ?? [];
          if (invalid.length > 0) {
            throw new SchemaStructureError(
              resource,
              "create returned a value that its validator rejects for these credentials",
              invalid,
            );
          }
          const missing = credentials.filter(
            (name) => created.credentials?.[name] === undefined,
          );
          if (missing.length === 0) return;
          throw new SchemaStructureError(
            resource,
            "create did not return these credentials",
            missing,
          );
        },
        async function* () {
          if (!computedPrimaryKey) return;
          assertComputedFields(resource, computedPrimaryKey);
          await validateValues(
            resource,
            revealSensitive(computedPrimaryKey),
            "create",
            isSensitiveMarker,
          );
        },
        // Written before the read, as no write follows a lost hold or a
        // stopped process. If the provider assigned the key and the class has
        // no `find`, no later deploy could find the resource without it.
        async function* () {
          if (!unread()) return;
          yield* params.persist({ ...record(), needsRead: true }, "created");
        },
        async function* () {
          const readResult = yield* readResourceOperation(
            step,
            {
              resource,
              key: resource.keyOf(output),
              resourceParams: sentParams,
              persistedOutput: params.persistedOutput,
              emit: params.emit,
              maxOperationAttempts: params.maxOperationAttempts,
            },
            resource.readLagsCreate
              ? { retryNotFoundMs: READ_AFTER_CREATE_RETRY_MS }
              : undefined,
          );
          output = { ...output, ...readResult };
        },
        async function* () {
          assertRequiredOutputs(resource, output);
          outputsRead = true;
          resource.setOutput(output);
        },
      ],
      unread,
    );

    yield* emitLifecycleEvent(params, "create", "success");
    return { tookOver: false };
  } catch (err) {
    yield* emitErrorEvent(params, "create", err);
    throw err;
  }
}

/**
 * Returns the part of the key that params do not supply, for a resource
 * that the provider reported as already existing. A class with `find` gets
 * it from `find`. A class without `find` has its whole key in params, unless
 * the provider assigns the key.
 *
 * The create fails when the resource cannot be told apart from others: the
 * provider assigns the key and the class has no `find`, or `find` finds no
 * resource. `find` itself fails when several resources match.
 */
async function* existingKey(
  step: StepRunner,
  params: CreateResourceParams,
  error: ResourceAlreadyExistsError,
): AsyncGenerator<unknown, DurableObject, unknown> {
  const { resource, resourceParams } = params;
  let reason: string;
  if (resource.find) {
    const key = yield* step.run("create:existing", () =>
      findResourceKey(resource, resourceParams),
    );
    if (key) return key;
    reason = "find did not find the resource";
  } else if (hasComputedPrimaryKey(resource)) {
    reason =
      `the provider assigns its key, and ${resource.type} has no find ` +
      `operation to look the key up`;
  } else {
    return {};
  }
  throw new ResourceAlreadyExistsError(
    `Cannot create ${resource.id}: ${error.message}. Deploy cannot take ` +
      `over the existing resource, because ${reason}.`,
    { cause: error },
  );
}

/**
 * Reads the key in params, and returns whether the resource exists. A
 * pending read reports a resource that exists and has not finished, as in
 * the create effect's lookup. See `getLookupFunction`.
 */
async function* existsAtParamsKey(
  step: StepRunner,
  resource: BaseResource & Required<Pick<BaseResource, "read">>,
  params: CreateResourceParams,
): AsyncGenerator<unknown, boolean, unknown> {
  const { resourceParams } = params;
  const found = yield* runPendingOperation(
    step,
    "create:creating-read",
    async (context) => {
      try {
        await callProvider(params, () =>
          resource.read(
            resource.keyOf(resourceParams),
            context,
            revealSensitive(resourceParams),
          ),
        );
        return { exists: true };
      } catch (error) {
        if (ResourceNotFoundError.is(error)) return { exists: false };
        // A throttled read is thrown, so that `runPendingOperation` reads
        // again.
        if (!ResourceOperationPendingError.is(error) || error.throttled) {
          throw error;
        }
        return { exists: true };
      }
    },
    params.maxOperationAttempts,
    undefined,
    reportWait(params, "read"),
  );
  return Boolean(found?.exists);
}

/**
 * Takes over the existing resource that has `key` and the key fields in
 * params: reads it, and records it with the params the read returned.
 *
 * `sent` holds the credential versions of the create that the lookup found,
 * which the read and the record take in place of those in params. See
 * `withSentVersions`.
 */
async function* takeOver(
  step: StepRunner,
  params: CreateResourceParams,
  key: DurableObject,
  sent?: Record<string, string>,
  original?: StateNode,
): AsyncGenerator<unknown, { tookOver: boolean }, unknown> {
  const { resource } = params;
  const resourceParams = withSentVersions(params.resourceParams, sent);
  if (!resource.read) throw noReadError(resource);
  const {
    output: read,
    remote,
    invalidFields,
  } = yield* readRemoteOperation(step.scope("create:takeover"), {
    resource,
    key: resource.keyOf({ ...resourceParams, ...key }),
    resourceParams,
    emit: params.emit,
    maxOperationAttempts: params.maxOperationAttempts,
  });

  // A resource that exists has no credential that deploy can read, so each
  // gets a marker with no version.
  const output = addCredentialMarkers(resource, { ...key, ...read });
  yield* params.persist(
    {
      ...resourceRecord(
        params,
        {
          lastOperation: "create",
          params: resource.toState(
            takeoverParams(
              resource,
              resourceParams,
              remote,
              invalidFields,
              Boolean(sent),
            ),
          ),
          output: resource.toState(output),
        },
        original,
      ),
      hasObservedParams: true,
    },
    "taken-over",
  );
  // The caller can update the resource, or read it again, to get a missing
  // output. When that is not safe, the next deploy does it.
  if (params.outputsInUse) assertRequiredOutputs(resource, output);
  resource.setOutput(output);
  yield* emitLifecycleEvent(params, "create", "success", {
    reason: "taken-over",
  });
  return { tookOver: true };
}

/**
 * Fails the takeover of a resource whose class has no `read`, after the
 * "creating" record was written. The resource exists, so the outcome is
 * known, and no "creating" record is left.
 */
async function* refuseUnreadable(
  params: CreateResourceParams,
): AsyncGenerator<unknown, void, unknown> {
  if (params.resource.read) return;
  yield* restoreRecord(params, params.replaces ?? params.prior);
  throw noReadError(params.resource);
}

function noReadError(resource: BaseResource): Error {
  return new Error(
    `Cannot take over ${resource.id}: ${resource.type} has no read ` +
      `operation, so its params cannot be compared with config. Delete ` +
      `the existing resource and deploy again.`,
  );
}

/**
 * Fails the create of a replacement when the existing resource has the key
 * of the resource it replaces. That resource is the replaced one, if its
 * delete has not taken effect, or the replacement, if a create with an
 * unknown outcome made it. Deploy cannot tell which, and a takeover of the
 * replaced one would keep it as the replacement.
 *
 * The record of the replaced resource is written back, so the next deploy
 * replaces the resource again.
 */
async function* refuseReplaced(
  params: CreateResourceParams,
  key: DurableObject,
  unknownOutcome = false,
): AsyncGenerator<unknown, void, unknown> {
  const { resource, resourceParams, replaces } = params;
  if (!replaces) return;
  const existing = resource.keyOf({ ...resourceParams, ...key });
  if (changedKeys(existing, resource.keyOf(replaces.output)).length > 0) return;
  // Either instance may be live. Destroy needs both sets of edges even
  // if the next deployment never declares the replacement.
  const restored = { ...replaces };
  if (unknownOutcome) {
    const { changed } = diffParams(
      comparedSchema(resource, replaces.params, resourceParams),
      replaces.params,
      resourceParams,
      { canUpdate: Boolean(resource.update) },
    );
    const pending = replaces.pendingUpdate;
    const Resource = resource.constructor as unknown as Parameters<
      typeof pendingLoss
    >[0];
    restored.pendingUpdate = {
      dependsOn: [
        ...new Set([...(pending?.dependsOn ?? []), ...params.dependsOn]),
      ],
      fields: [...new Set([...(pending?.fields ?? []), ...changed])],
      ...pendingLoss(Resource, replaces, resourceParams),
    };
  }
  yield* restoreRecord(params, restored);
  throw new ResourceAlreadyExistsError(
    `Cannot create the replacement of ${resource.id}: a resource with the ` +
      `key of the resource that it replaces exists after the delete. ` +
      `Deploy does not take it over as the replacement. The next deploy ` +
      `deletes it and creates the replacement again.`,
  );
}

/**
 * Writes back `record`, which defaults to the record that the create started
 * from. Clears the record if there is none.
 */
async function* restoreRecord(
  params: CreateResourceParams,
  record: StateNode | undefined = params.prior,
  stage: PersistStage = "restored",
): AsyncGenerator<unknown, void, unknown> {
  if (!record) {
    yield* params.persist(null, stage);
    return;
  }
  yield* params.persist(
    {
      ...toPersistedState(record, record.dependsOn ?? params.dependsOn),
      retired: record.retired ?? [],
    },
    stage,
  );
}

/**
 * True when the execution lost the deployment hold. The record is then left
 * as it is: the restore is a state write, which a lost holder must not make,
 * and its `VersionConflict` would hide the error if the new holder has
 * written the record since.
 */
function isHoldLost(error: unknown): boolean {
  return DeploymentHoldLostError.is(error);
}

/**
 * Returns `ResourceCreationUnknownError` for a create that is still pending
 * after its last attempt, when that attempt carried a callback context. A
 * provider sets the context only once its call has applied, so the resource
 * may exist, and the "creating" record is kept for the next deploy to check.
 * A pending attempt with no context did not apply its call, such as after a
 * rate limit, and this returns `undefined`.
 */
function appliedPendingError(
  resource: BaseResource,
  error: unknown,
): ResourceCreationUnknownError | undefined {
  if (!(error instanceof PendingAttemptsExhaustedError)) return undefined;
  if (!error.pending.callbackContext) return undefined;
  const next =
    resource.find || readsKeyFromParams(resource)
      ? "The next deploy checks for it, and records it if it exists."
      : "The next deploy can't look it up, so check for it before you deploy again.";
  return new ResourceCreationUnknownError(
    `The create of ${resource.id} remained pending after ` +
      `${error.attempts} attempts, so the resource may exist. ${next} The ` +
      `last attempt ended with: ${error.pending.message}`,
    { cause: error.pending },
  );
}

/**
 * True for an error after which the create may have made the resource:
 * `perform` ran, and neither it nor a lookup settled the outcome.
 */
function isOutcomeUnknown(error: unknown): boolean {
  return (
    ResourceCreationUnknownError.is(error) ||
    (error instanceof WorkflowEffectError &&
      error.code === "EFFECT_OUTCOME_UNKNOWN")
  );
}

/**
 * The record written before the create is attempted. Its output holds the
 * key fields that params supply, so that the resource can be read or deleted
 * from the record alone.
 */
function creatingRecord(params: CreateResourceParams): PersistedResourceState {
  const { resource, resourceParams } = params;
  return resourceRecord(params, {
    lastOperation: "creating",
    params: resource.toState(resourceParams),
    output: resource.toState(definedKey(resource, resourceParams)),
  });
}

function definedKey(
  resource: BaseResource,
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(resource.keyOf(values)).filter(
      ([, value]) => value !== undefined,
    ),
  );
}

/** The params a read can confirm when taking over an existing resource. */
export function takeoverParams(
  resource: BaseResource,
  resourceParams: Record<string, unknown>,
  remote: Record<string, unknown> | undefined,
  invalidFields: string[],
  sent: boolean,
) {
  // A read cannot report a credential's value. A marker in the read is the
  // marker of the params that the read received, so it shows only that the
  // field exists. Unless deploy sent a create, such a field counts as
  // unread. The update after the takeover then sends the value. No field that
  // only a replace changes takes a credential, as plan refuses one, so the
  // update can send every such field.
  const observed = Object.fromEntries(
    Object.entries(trustedValues(resource, remote ?? {}, invalidFields)).filter(
      ([, value]) => sent || findCredentialMarkers(value).length === 0,
    ),
  );
  return observedParams(resource, observed, resourceParams);
}

/**
 * The params to record for a resource that create took over: the desired
 * params, with the defaults of the params that config leaves unset, each
 * with the value that the read returned.
 *
 * A param that the read did not return is left out, so the comparison with
 * config that follows updates it. It keeps its desired value instead when a
 * difference in it would replace the resource, because a replace needs
 * evidence that the param differs.
 */
function observedParams(
  resource: BaseResource,
  remote: Record<string, unknown>,
  desired: Record<string, unknown>,
): Record<string, unknown> {
  const set = Object.entries(
    hideSensitive(resource, withDefaults(resource.schema, desired)),
  ).filter(([, value]) => value !== undefined);
  const unread = Object.fromEntries(
    set.filter(([name]) => remote[name] === undefined),
  );
  const { changed, replaceFields } = diffParams(
    comparedSchema(resource, unread),
    {},
    unread,
    { canUpdate: Boolean(resource.update) },
  );
  const kept = new Set(replaceFields.map((field) => field.name));
  const leftOut = new Set(changed.filter((name) => !kept.has(name)));
  return Object.fromEntries(
    set
      .filter(([name]) => !leftOut.has(name))
      .map(([name, value]) => [
        name,
        remote[name] !== undefined ? remote[name] : value,
      ]),
  );
}

/**
 * Removes from `remote` each invalid field that would replace the resource
 * if it differed from the params, so that the field is recorded with its
 * desired value. Recording the invalid value would make the next plan
 * replace the resource over it.
 */
function trustedValues(
  resource: BaseResource,
  remote: Record<string, unknown>,
  invalidFields: string[],
): Record<string, unknown> {
  const distrusted = new Set(
    invalidFields.filter((name) => distrustsInvalidValue(resource, name)),
  );
  return Object.fromEntries(
    Object.entries(remote).filter(([name]) => !distrusted.has(name)),
  );
}

function resourceRecord(
  params: CreateResourceParams,
  fields: Pick<PersistedResourceState, "lastOperation" | "params" | "output">,
  original?: StateNode,
): PersistedResourceState {
  const { resource } = params;
  return {
    id: resource.id,
    group: resource.group,
    type: resource.type,
    provider: original?.provider ?? resource.provider,
    lastOperationAt: new Date().toISOString(),
    // State records the real outputs in place of output refs.
    config: original?.config ?? recordedConfig(resource, params.resourceParams),
    dependsOn: params.dependsOn,
    // A takeover through `find` writes no "creating" record, so each write
    // carries the list of a create-first replace.
    retired: otherInstances(
      resource,
      fields.output,
      params.retired ?? params.prior?.retired,
    ),
    ...fields,
  };
}

/**
 * The retired instances in `retired` that do not have the key in `output`.
 * Code can take back the key of an instance that an earlier deploy retired
 * and failed to delete. The record then describes the resource with that
 * key, and the cleanup would delete it if it also stayed in the list. A key
 * that the provider has not assigned yet matches no instance.
 */
export function otherInstances(
  resource: BaseResource,
  output: Record<string, unknown>,
  retired: RetiredInstance[] | undefined,
): RetiredInstance[] | undefined {
  const key = resource.keyOf(output);
  return retired?.filter(
    (instance) => changedKeys(key, resource.keyOf(instance.output)).length > 0,
  );
}

/**
 * `key` is what create, or the lookup, returned. `lookedUp` is set when the
 * lookup settled the attempt, so that create did not report what it made.
 * `credentials` holds the version of each credential that create returned,
 * and never its value.
 */
type CreateAttemptResult = {
  key?: DurableObject;
  lookedUp?: true;
  credentials?: Record<string, string>;
  /** The credentials whose value from create failed its validator. */
  invalid?: string[];
  /**
   * The version of each credential that create received. Absent from an
   * effect recorded before effects returned versions.
   */
  sent?: Record<string, string>;
  /**
   * Set when a delivery performed the create again over an earlier perform
   * whose outcome was not recorded, with no lookup to check what that
   * perform made.
   */
  repeated?: true;
};

/**
 * Runs one create attempt as an effect, so a create whose outcome is unknown
 * is looked up before it runs again. The outcome is unknown when the process
 * stops before the attempt is recorded, or when create throws
 * `ResourceCreationUnknownError`. Every other error fails the attempt,
 * including `ResourceAlreadyExistsError`, which `createResourceOperation`
 * answers with a takeover, and `ResourceOperationPendingError`, which sends
 * the caller to the next attempt. A pending attempt with no callback context
 * did not apply its call. A pending attempt with a callback context applied
 * its call, and the next attempt only waits or checks. See
 * `appliedPendingError`.
 *
 * Each attempt has its own effect ID, because a pending attempt fails its
 * effect and the next attempt calls create again with a new callback
 * context. An attempt whose create asks questions has another effect after
 * each answer.
 */
async function* createAttempt(
  step: StepRunner,
  params: CreateResourceParams,
  attempt: number,
  context: ResourceOperationContext | undefined,
): AsyncGenerator<unknown, CreateAttemptResult, any> {
  const { resource, resourceParams } = params;
  const conversation = pausableCreate(
    (answer) =>
      resource.create(
        revealCredentials(revealForCall(resource, resourceParams), resource),
        context,
        answer,
      ),
    params.answer && answerFor(resource, params.answer),
  );
  // The effect's input names the credential versions that the first delivery
  // of this attempt sent. A redelivery holds no value for those versions, and
  // may have rotated to newer ones. With the newer versions in its input, the
  // effect would refuse to continue the create that the first delivery began.
  const firstSent = yield* step.run(`create:remote:sent:${attempt}`, async () =>
    getSentVersions(resourceParams),
  );
  const effectParams = withSentVersions(resourceParams, firstSent);
  const lookup = getLookupFunction(resource, resourceParams, firstSent);
  // The effect does not record why an attempt's outcome stayed unknown. The
  // last error in this delivery is kept, so that an effect that runs out of
  // attempts can report it.
  let lastError: unknown;
  // The effect asks for a lookup only when an earlier perform's outcome is
  // unknown. Without one, this delivery performs the create again, and the
  // result records that, so that each replay warns the same way.
  let repeated = false;

  // An effect ends when `create` asks a question, so that the record can change
  // while `create` waits. The next effect continues `create` with the answer.
  for (let questions = 0; ; questions += 1) {
    const key = questions ? `${attempt}:${questions}` : `${attempt}`;
    let result: CreateAttemptResult | CreateAsked;
    try {
      result = yield* createEffect(key);
    } catch (error) {
      throw withLastError(error, lastError);
    }
    repeated ||= Boolean(result.repeated);
    if (!("asked" in result)) {
      return repeated ? { ...result, repeated: true } : result;
    }

    // `create` asks before it changes the provider, so the record that it
    // started from is written back while it waits. A deploy that stops here
    // then leaves no new "creating" record. If an earlier perform was cut off,
    // it may have made the resource, so the "creating" record stays.
    const unchanged = !repeated;
    if (unchanged) yield* restoreRecord(params, params.prior, `asking:${key}`);
    yield* step.run(`create:ask:${key}`, conversation.reply);
    if (unchanged) {
      yield* params.persist(creatingRecord(params), `creating:${key}`);
    }
  }

  function createEffect(key: string) {
    return step.effect<CreateAttemptResult | CreateAsked>(
      `create:remote:effect:${key}`,
      {
        effectId: createEffectId(params.executionId, resource.id, key),
        operation: `notation:create:${resource.type}`,
        input: (context
          ? { params: effectParams, context }
          : { params: effectParams }) as DurableObject,
        retryIn: CREATE_LOOKUP_RETRY_MS,
        maxAttempts: Math.min(
          params.maxOperationAttempts ?? DEFAULT_MAX_OPERATION_ATTEMPTS,
          MAX_CREATE_LOOKUP_ATTEMPTS,
        ),
        lookup: async () => {
          if (!lookup) {
            repeated = true;
            return { status: "not-found" };
          }
          try {
            return await callProvider(params, lookup);
          } catch (error) {
            lastError = error;
            throw error;
          }
        },
        perform: async (): Promise<CreateAttemptResult | CreateAsked> => {
          try {
            const next = await conversation.run();
            if (next === ASKED) {
              return { asked: true, ...(repeated ? { repeated: true } : {}) };
            }
            // The effect records what this returns, so the credentials are
            // taken out of the result first.
            const { key, credentials, invalid } = await holdCreated(
              resource,
              next,
            );
            return {
              key: key
                ? hideSensitive(resource, resource.toResult(key))
                : undefined,
              ...(credentials ? { credentials } : {}),
              ...(invalid ? { invalid } : {}),
              sent: getSentVersions(resourceParams),
              ...(repeated ? { repeated: true as const } : {}),
            };
          } catch (error) {
            // The effect records the error. See `runPendingOperation`.
            lastError = scrubCallError(error, operationScrubber(params));
            throw markSentVersions(lastError, getSentVersions(resourceParams));
          }
        },
        failsOn: (error) =>
          lookup === undefined || !ResourceCreationUnknownError.is(error),
      },
    );
  }
}

/** The result of an effect that ended because `create` asked a question. */
type CreateAsked = { asked: true; repeated?: true };

const ASKED = Symbol("asked");

/**
 * Runs `create` so that it can wait for an answer between two steps. The
 * running `create` and the answers are only in memory, and are never saved. In
 * a new process, `run` starts `create` from the beginning, and `create` asks
 * its questions again.
 */
function pausableCreate<Created>(
  create: (answer?: AnswerRequest) => Promise<Created>,
  answerer: AnswerRequest | undefined,
) {
  let running: Promise<Created> | undefined;
  let asked = Promise.withResolvers<typeof ASKED>();
  let question: CreateRequest | undefined;
  let answer: ((reply: Promise<CreateAnswer>) => void) | undefined;
  let reply: Promise<CreateAnswer> | undefined;

  const pause: AnswerRequest = (request) =>
    new Promise((resolve) => {
      question = request;
      answer = resolve;
      asked.resolve(ASKED);
    });

  return {
    /**
     * Starts or continues `create`. Returns its result, or `ASKED` when it asks
     * a question.
     */
    async run(): Promise<Created | typeof ASKED> {
      asked = Promise.withResolvers();
      if (running && reply) answer?.(reply);
      else running = create(answerer && pause);
      reply = undefined;
      return Promise.race([running, asked.promise]);
    },
    /**
     * Gets the answer to the question. `create` continues only in the next
     * `run`, after its "creating" record is written again.
     */
    async reply(): Promise<void> {
      // A new process that replays the effect has no question. The next `run`
      // then starts `create` from the beginning.
      if (!question || !answerer) return;
      reply = answerer(question);
      // `reply` also passes an error to `create`, which can then clean up.
      await reply.catch(() => {});
    },
  };
}

/**
 * The length of the shortest answer that is removed from errors. A shorter
 * answer is probably a typing mistake. If the answer is "e", for example,
 * removing each "e" would make the instructions in the error unreadable.
 */
const MIN_SECRET_LENGTH = 8;

/**
 * Returns a function that passes the requests of the resource's `create` to
 * `answer`. It records each value of at least `MIN_SECRET_LENGTH` characters as
 * a secret, so that the value is removed from errors.
 */
function answerFor(
  resource: BaseResource,
  answer: ResourceAnswerer,
): AnswerRequest {
  return async (request) => {
    const reply = await answer({
      ...request,
      ...(request.problem && { problem: scrubSecretValues(request.problem) }),
      resourceId: resource.id,
    });
    if (reply.kind === "answer" && reply.value.length >= MIN_SECRET_LENGTH) {
      recordSecretStrings(reply.value);
    }
    return reply;
  };
}

/**
 * Adds the last error of the attempts to the error of an effect whose
 * outcome stayed unknown, as its cause and in its message.
 */
function withLastError(error: unknown, lastError: unknown): unknown {
  if (
    !(error instanceof WorkflowEffectError) ||
    error.code !== "EFFECT_OUTCOME_UNKNOWN" ||
    !(lastError instanceof Error)
  ) {
    return error;
  }
  const explained = new WorkflowEffectError(
    error.code,
    `${error.message}. The last attempt ended with: ${lastError.message}`,
  );
  Object.defineProperty(explained, "cause", {
    value: lastError,
    writable: true,
    configurable: true,
  });
  return explained;
}

/** Warns that deploy creates the resource again. See `CreateRepeatedEvent`. */
async function* emitCreateRepeated(
  params: CreateResourceParams,
): AsyncGenerator<unknown, void, unknown> {
  yield* params.emit({
    level: "warn",
    event: "reconciler.create.repeated",
    ...eventContext(params.resource.group),
    resourceId: params.resource.id,
    resourceType: params.resource.type,
  });
}

function createEffectId(
  executionId: string,
  resourceId: string,
  attempt: string,
): string {
  return [
    "notation:create",
    encodeURIComponent(executionId),
    encodeURIComponent(resourceId),
    attempt,
  ].join(":");
}

/**
 * Returns the effect's lookup for a resource's create:
 * 1. With `find`, it calls `find`.
 * 2. With `read` and a key made only of params, it reads that key.
 * 3. Otherwise there is no lookup, so an unknown outcome stays unknown.
 */
function getLookupFunction(
  resource: BaseResource,
  resourceParams: Record<string, unknown>,
  sent: Record<string, string>,
): (() => Promise<EffectLookup<CreateAttemptResult>>) | undefined {
  const { find } = resource;
  // A lookup cannot tell which delivery's create made the resource, so it
  // reports the versions of the first delivery, which are the oldest that
  // the resource can hold. A refresh then sends a newer version. Neither
  // `find` nor `read` receives credential values, so the lookup's answer does
  // not depend on the version.
  const settled = (key?: DurableObject) =>
    ({
      status: "settled",
      result: { key, lookedUp: true, sent },
    }) as const;
  if (find) {
    return async () => {
      const key = await findResourceKey(resource, resourceParams);
      return key ? settled(key) : { status: "not-found" };
    };
  }
  if (readsKeyFromParams(resource)) {
    return async () => {
      try {
        await resource.read(
          resource.keyOf(resourceParams),
          undefined,
          revealSensitive(resourceParams),
        );
      } catch (error) {
        if (ResourceNotFoundError.is(error)) return { status: "not-found" };
        // A pending read reports a resource that exists and has not finished.
        // A throttled read doesn't, so the lookup throws and runs again later.
        if (!ResourceOperationPendingError.is(error) || error.throttled) {
          throw error;
        }
      }
      return settled();
    };
  }
  return undefined;
}

/**
 * Returns whether a create that starts from a "creating" record can look for
 * the resource that the earlier create may have made, and take it over.
 */
export function canRecoverCreate(resource: BaseResource): boolean {
  return (
    Boolean(resource.read) &&
    (Boolean(resource.find) || readsKeyFromParams(resource))
  );
}

/**
 * Returns whether a resource has `read` and a key made only of params, so
 * that it can be read before deploy knows that it exists.
 */
function readsKeyFromParams(
  resource: BaseResource,
): resource is BaseResource & Required<Pick<BaseResource, "read">> {
  // The record is written before create checks for a conflict. A read
  // after a crash can therefore find somebody else's resource.
  return (
    !resource.requireCreateResult &&
    Boolean(resource.read) &&
    !hasComputedPrimaryKey(resource)
  );
}

function hasComputedPrimaryKey(resource: BaseResource) {
  return Object.values(resource.schema).some(
    (item) => item.propertyType === "computed" && item.primaryKey,
  );
}
