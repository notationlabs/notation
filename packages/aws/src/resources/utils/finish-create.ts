import { matchError } from "@notation/blueprints-core";
import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { awsCallMayHaveTakenEffect } from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";

type Context = ResourceOperationContext | undefined;

/** How often a create tries the calls after the first one, in about 4 minutes. */
const ATTEMPTS = 8;

const failures = new Map<string, unknown>();
const nameOf = (type: string, key: string) => `${type} ${key}`;

/** The key of the resource that an earlier attempt of this create made. */
export const createdKey = (context: Context): string | undefined =>
  typeof context?.created === "string" ? context.created : undefined;

/**
 * Makes the calls that a resource needs after the one that created it. It
 * never fails for an error of AWS, because deploy would then forget the
 * resource. The create has to return the key, so that deploy records it. The
 * read that follows throws the error from `checkCreated`, and the next deploy
 * finds the difference and updates the resource.
 */
export async function finishCreate(
  type: string,
  key: string,
  context: Context,
  calls: (context: ResourceOperationContext) => Promise<unknown>,
): Promise<void> {
  const created = { ...context, created: key };
  try {
    await calls(created);
  } catch (error) {
    const temporary =
      ResourceOperationPendingError.is(error) ||
      matchError(error)?.kind === "retry" ||
      awsCallMayHaveTakenEffect(error);
    if (temporary && Number(context?.waits ?? 0) < ATTEMPTS) {
      const progress = ResourceOperationPendingError.is(error)
        ? error.callbackContext
        : undefined;
      throw waiting(`AWS to configure the new ${nameOf(type, key)}`, {
        ...created,
        ...progress,
        waits: context?.waits,
      });
    }
    failures.set(nameOf(type, key), error);
  }
}

/** Throws the error that `finishCreate` kept for a resource, once. */
export function checkCreated(type: string, key: string): void {
  const name = nameOf(type, key);
  if (!failures.has(name)) return;
  const error = failures.get(name);
  failures.delete(name);
  throw new Error(
    `AWS created the ${name}, but deploy couldn't configure it: ${error instanceof Error ? error.message : String(error)} Fix the cause, then deploy again to finish it.`,
    { cause: error },
  );
}
