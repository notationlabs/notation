import type { StateNode } from "@notation/state";
import { eventContext } from "../events";
import {
  hideSensitive,
  isCredentialMarker,
  isSensitiveMarker,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  revealSensitive,
  validateValues,
  ValueValidationError,
  type BaseResource,
  type DurableObject,
} from "@notation/resource";
import {
  decideDriftAction,
  type DriftRead,
  type ResourceAction,
} from "../plan";
import {
  type ResolvedResourceParams,
  type StepRunner,
  callProvider,
  emitLifecycleEvent,
  emitErrorEvent,
} from "./operation.types";
import {
  PendingAttemptsExhaustedError,
  runPendingOperation,
  reportWait,
} from "./operation.pending";
import { omitCredentials } from "../credentials";
import { revealForLookup } from "../sensitive";

export type ReadOptions = {
  /**
   * Reads again after this many milliseconds when the read throws a
   * `ResourceNotFoundError`, up to `maxOperationAttempts` reads.
   */
  retryNotFoundMs?: number;
};

export async function* readResourceOperation(
  step: StepRunner,
  params: ResolvedResourceParams,
  options?: ReadOptions,
): AsyncGenerator<unknown, Record<string, unknown>, unknown> {
  return (yield* readRemoteOperation(step, params, options)).output;
}

/**
 * Reads the resource. `output` is the read merged over the desired params.
 * `remote` holds only what the read returned. It is undefined in a dry run,
 * and for a class with no read. `invalidFields` lists the fields of the read
 * that failed their validator.
 */
export async function* readRemoteOperation(
  step: StepRunner,
  params: ResolvedResourceParams,
  options?: ReadOptions,
): AsyncGenerator<
  unknown,
  {
    output: Record<string, unknown>;
    remote?: Record<string, unknown>;
    invalidFields: string[];
  },
  unknown
> {
  yield* emitLifecycleEvent(params, "read", "start");

  if (params.dryRun) {
    yield* emitLifecycleEvent(params, "read", "dry-run");
    return { output: {}, invalidFields: [] };
  }

  try {
    if (!params.resource.read) {
      const merged = params.persistedOutput
        ? { ...params.persistedOutput, ...params.resourceParams }
        : params.resourceParams;

      yield* emitLifecycleEvent(params, "read", "skip", {
        reason: "read-not-implemented",
      });
      return { output: merged as Record<string, unknown>, invalidFields: [] };
    }

    const remote = yield* runPendingOperation(
      step,
      "read:remote",
      async (context) => {
        try {
          // The step records what this returns, and state records the read.
          const { resource } = params;
          const read = await callProvider(params, () =>
            resource.read!(
              params.key ?? resource.key,
              context,
              revealSensitive(params.resourceParams),
            ),
          );
          return hideSensitive(
            resource,
            omitCredentials(resource, resource.toResult(read)),
          );
        } catch (error) {
          const retryAfterMs = options?.retryNotFoundMs;
          if (retryAfterMs === undefined || !ResourceNotFoundError.is(error)) {
            throw error;
          }
          throw new ResourceOperationPendingError(error.message, {
            cause: error,
            retryAfterMs,
            callbackContext: context,
          });
        }
      },
      params.maxOperationAttempts,
      undefined,
      reportWait(params, "read"),
    );
    const invalidFields = remote
      ? yield* warnInvalidValues(params, remote)
      : [];

    const mergedOutput = {
      ...params.resourceParams,
      ...remote,
    };

    yield* emitLifecycleEvent(params, "read", "success");
    return {
      output: mergedOutput,
      remote: remote ?? undefined,
      invalidFields,
    };
  } catch (err) {
    yield* emitErrorEvent(params, "read", err);
    throw err;
  }
}

/**
 * Emits a warning for each field of `remote` that fails its validator, and
 * returns those fields. The read is what the provider holds, so it stands
 * rather than failing. Drift compares such a field with the params, and
 * deploy updates it, unless changing the field would replace the resource:
 * then drift skips it, and a takeover records the desired value. See
 * `distrustsInvalidValue`.
 */
async function* warnInvalidValues(
  params: ResolvedResourceParams,
  remote: Record<string, unknown>,
): AsyncGenerator<unknown, string[], unknown> {
  const invalid: string[] = [];
  for (const [field, value] of Object.entries(remote)) {
    try {
      // A read can return the credential markers of the params it received,
      // for the part of a param that the remote still holds.
      await validateValues(
        params.resource,
        { [field]: revealSensitive(value) },
        "read",
        (entry) => isCredentialMarker(entry) || isSensitiveMarker(entry),
      );
    } catch (error) {
      if (!ValueValidationError.is(error)) throw error;
      invalid.push(field);
      yield* params.emit({
        level: "warn",
        event: "reconciler.read.invalid-value",
        ...eventContext(params.resource.group),
        resourceId: params.resource.id,
        resourceType: params.resource.type,
        field,
        issues: error.issues,
      });
    }
  }
  return invalid;
}

/**
 * Calls the resource's `find`, and returns the key it found, or null when it
 * found no resource.
 */
export async function findResourceKey(
  resource: BaseResource,
  resourceParams: Record<string, unknown>,
): Promise<DurableObject | null> {
  try {
    const key = await callProvider({ resource, resourceParams }, () =>
      resource.find!(revealForLookup(resource, resourceParams)),
    );
    return hideSensitive(resource, resource.toResult(key));
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return null;
    throw error;
  }
}

/**
 * Reads the remote to compare it against persisted state. An absent resource
 * is a fact about the world rather than a failure, so it is reported as such;
 * every other error still propagates.
 */
export async function* readDriftOperation(
  step: StepRunner,
  params: ResolvedResourceParams,
  options?: ReadOptions,
): AsyncGenerator<unknown, DriftRead, unknown> {
  try {
    const { output, invalidFields } = yield* readRemoteOperation(
      step,
      params,
      options,
    );
    // Reuse the time of this read even if deploy resumes after the lag expires.
    const readAt = params.resource.readLag
      ? yield* step.run("read:time", () => Date.now())
      : undefined;
    return { kind: "present", output, invalidFields, readAt };
  } catch (error) {
    // With `retryNotFoundMs`, `readRemoteOperation` turns each
    // `ResourceNotFoundError` into a pending error, also after the last read.
    const cause =
      options?.retryNotFoundMs !== undefined &&
      error instanceof PendingAttemptsExhaustedError
        ? error.pending.cause
        : error;
    if (ResourceNotFoundError.is(cause)) return { kind: "absent" };
    throw error;
  }
}

/**
 * The drift gate, shared by every driver: a noop is only trusted once the
 * remote has been read back, because the provider may have drifted from
 * persisted state, which upgrades the decision. A resource with no read has
 * no remote to compare, so its noop stands. `driftDetection` defaults to on
 * here and nowhere else. Any other decision passes through untouched.
 */
export async function* applyDriftDetection(
  step: StepRunner,
  params: ResolvedResourceParams & {
    action: ResourceAction;
    driftDetection?: boolean;
    recentUpdates?: StateNode["recentUpdates"];
    /** See `decideDriftAction`. */
    onlyPossible?: boolean;
  },
): AsyncGenerator<unknown, ResourceAction, unknown> {
  const { action, driftDetection, recentUpdates, onlyPossible, ...readParams } =
    params;
  if (
    action.decision !== "noop" ||
    !(driftDetection ?? true) ||
    !readParams.resource.read
  ) {
    return action;
  }

  const driftRead = yield* readDriftOperation(step, readParams);
  return decideDriftAction({
    resource: readParams.resource,
    params: readParams.resourceParams,
    recentUpdates,
    onlyPossible,
    driftRead,
  });
}
