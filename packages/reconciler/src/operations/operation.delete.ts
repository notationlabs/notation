import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  revealSensitive,
} from "@notation/resource";
import {
  type DeleteResourceParams,
  type StepRunner,
  callProvider,
  emitLifecycleEvent,
  emitErrorEvent,
} from "./operation.types";
import { runPendingOperation, reportWait } from "./operation.pending";
import { findResourceKey } from "./operation.read";
import { getOperationState } from "../credentials";
import { mustPropagate } from "../durable/graph";

/**
 * Deletes the resource, and then removes its record with `remove`.
 */
export async function* deleteResourceOperation(
  step: StepRunner,
  params: DeleteResourceParams,
): AsyncGenerator<unknown, void, unknown> {
  yield* emitLifecycleEvent(params, "delete", "start");

  if (params.dryRun) {
    yield* emitLifecycleEvent(params, "delete", "dry-run");
    return;
  }

  try {
    if (params.creating) {
      const skip = yield* findCreatedResource(step, params);
      if (skip) {
        yield* emitLifecycleEvent(params, "delete", "skip", { reason: skip });
        yield* params.remove();
        return;
      }
    }

    try {
      yield* runPendingOperation(
        step,
        "delete:remote",
        (context) =>
          callProvider(params, () =>
            params.resource.delete(
              params.resource.key,
              getOperationState(params.resource),
              context,
              revealSensitive(params.deletion, () => undefined),
            ),
          ),
        params.maxOperationAttempts,
        undefined,
        reportWait(params, "delete"),
      );
    } catch (error) {
      // Absence is delete's goal state, so a delete that finds the resource
      // already gone — a crash-window replay, or an out-of-band removal —
      // has succeeded.
      if (!ResourceNotFoundError.is(error)) {
        // A stale 404 can orphan a live instance. A positive read cannot
        // rule out a delete that the provider will finish later.
        if (
          params.keep &&
          ResourceDeletionRefusedError.is(error) &&
          (yield* stillPresent(step, params))
        ) {
          yield* params.keep();
        }
        throw error;
      }
    }

    yield* params.remove();

    yield* emitLifecycleEvent(params, "delete", "success");
  } catch (err) {
    yield* emitErrorEvent(params, "delete", err);
    throw err;
  }
}

async function* stillPresent(
  step: StepRunner,
  params: DeleteResourceParams,
): AsyncGenerator<unknown, boolean, unknown> {
  const { resource, recordedParams, maxOperationAttempts, creating } = params;
  if (!resource.read || creating) return false;
  try {
    yield* runPendingOperation(
      step,
      "delete:read",
      async (context) => {
        await callProvider(params, () =>
          resource.read!(
            resource.key,
            context,
            revealSensitive(recordedParams),
          ),
        );
      },
      maxOperationAttempts,
    );
    return true;
  } catch (error) {
    if (mustPropagate(error)) throw error;
    return false;
  }
}

/**
 * Finds the key of the resource of a "creating" record, so that it can be
 * deleted. A class with `find` gets the key from `find`, with the record's
 * params. Any other class uses the key that the record holds.
 *
 * Returns the reason to remove only the record, or undefined to delete.
 */
async function* findCreatedResource(
  step: StepRunner,
  params: DeleteResourceParams,
): AsyncGenerator<unknown, "not-created" | "key-unknown" | undefined, unknown> {
  const { resource, recordedParams } = params;
  if (resource.requireCreateResult) {
    // A creating record proves only that we intended to use this name.
    if (resource.read) {
      const absent = yield* step.run("delete:check-unconfirmed", async () => {
        try {
          await callProvider(params, () =>
            resource.read!(
              resource.key,
              undefined,
              revealSensitive(recordedParams),
            ),
          );
          return false;
        } catch (error) {
          if (ResourceNotFoundError.is(error)) return true;
          throw error;
        }
      });
      if (absent) return "not-created";
    }
    throw new Error(
      `Cannot confirm that deploy created ${resource.id}. Check ownership before removing it.`,
    );
  }
  if (resource.find) {
    const key = yield* step.run("delete:find", () =>
      findResourceKey(resource, recordedParams),
    );
    if (!key) return "not-created";
    resource.setOutput({ ...resource.output, ...key });
  }
  return Object.values(resource.key).some((v) => v === undefined)
    ? "key-unknown"
    : undefined;
}
