import { match, type BlueprintError } from "@notation/blueprints";
import {
  actOnError,
  createMayHaveApplied,
  ResourceCreationUnknownError,
  type ErrorActions,
  type MessageAction,
} from "@notation/resource";
import { awsCallMayHaveTakenEffect } from "src/resources/utils/errors";

/**
 * Sends an AWS SDK command, such as
 * `() => cloudWatchLogsClient().send(new DeleteLogGroupCommand(input))`.
 * `errors` are the errors that the blueprint in `@notation/blueprints` lists
 * for the call. When the call fails with one of them, `send` calls
 * `actOnError` with the action for the error's code or kind from `actions`.
 * Every other error is thrown unchanged. The service's client has already
 * retried throttled and failed requests.
 *
 * The result can be undefined only when an action is `"return undefined"`.
 */
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: NoInfer<ErrorActions<E, MessageAction>>,
): Promise<T>;
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export function send<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  return run(call, errors, actions, { create: false });
}

/**
 * `send` for a call that creates a resource. By default, an `already exists`
 * error takes over the existing resource. When the create may have made the
 * resource, it fails with `ResourceCreationUnknownError`, so that deploy looks
 * the resource up before it creates it again. When the blueprint gives the
 * error a `callMayHaveApplied`, that value decides whether the create may
 * have made the resource.
 *
 * Make the calls that follow the create, such as one that sets a setting of
 * the new resource, inside `afterCreate` from `@notation/resource`. A
 * `retry` error of such a call would otherwise tell deploy that the create
 * made nothing.
 */
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: NoInfer<ErrorActions<E, MessageAction>>,
): Promise<T>;
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export function sendCreate<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  return run(call, errors, actions, { create: true });
}

async function run<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions: ErrorActions<BlueprintError> | undefined,
  options: { create: boolean },
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = match(errors, error);
    if (
      options.create &&
      createMayHaveApplied(known, awsCallMayHaveTakenEffect(error))
    ) {
      throw new ResourceCreationUnknownError(
        `AWS did not report whether the resource was created: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!known) throw error;
    return actOnError(known, error, actions, options);
  }
}
