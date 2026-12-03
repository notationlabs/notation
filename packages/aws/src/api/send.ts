import { match, type BlueprintError } from "@notation/blueprints";
import {
  actOnError,
  createMayHaveApplied,
  ResourceCreationUnknownError,
  type ErrorActions,
} from "@notation/resource";
import { awsCallMayHaveTakenEffect } from "src/resources/utils/errors";

/**
 * Sends an AWS SDK command, such as
 * `() => cloudWatchLogsClient().send(new DeleteLogGroupCommand(input))`.
 * When the call fails with one of `errors`, the blueprint's errors of the
 * call from `@notation/blueprints`, it acts on the error with `actOnError`
 * and the action for the error's code or kind from `actions`. It throws every
 * other error unchanged. The service's client has already retried throttled
 * and failed requests.
 */
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
): Promise<T>;
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export async function send<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = match(errors, error);
    if (!known) throw error;
    return actOnError(known, error, actions, false);
  }
}

/**
 * `send` for a call that creates a resource. An `already exists` error takes
 * over the existing resource by default. A create that may have made the
 * resource fails with `ResourceCreationUnknownError`, so that deploy looks
 * the resource up before it creates it again. `createMayHaveApplied` decides
 * it from the blueprint's `callMayHaveApplied` of the error, when the
 * blueprint gives one.
 */
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
): Promise<T>;
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export async function sendCreate<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = match(errors, error);
    if (createMayHaveApplied(known, awsCallMayHaveTakenEffect(error))) {
      throw new ResourceCreationUnknownError(
        `AWS did not report whether the resource was created: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!known) throw error;
    return actOnError(known, error, actions, true);
  }
}
