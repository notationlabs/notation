import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { awsCallMayHaveTakenEffect } from "./errors";
import { waiting } from "./wait";

/**
 * Makes a call that a create needs after the one that made the resource. A
 * later deploy would refuse the resource as one that it doesn't know. So if the
 * call can be made again, the next attempt gets `done` in its context, and must
 * not create the resource again. If AWS refuses the call, the new resource is
 * deleted.
 */
export async function configureNew(
  name: string,
  context: ResourceOperationContext | undefined,
  done: ResourceOperationContext,
  calls: {
    configure: () => Promise<unknown>;
    delete: () => Promise<unknown>;
  },
): Promise<void> {
  try {
    await calls.configure();
  } catch (error) {
    if (
      ResourceOperationPendingError.is(error) ||
      matchError(error)?.kind === "retry" ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`AWS to configure ${name}`, context, done);
    }
    // Not a refusal by AWS, such as a run that lost its hold on the deployment.
    if (!errorMetadata(error)) throw error;
    try {
      await calls.delete();
    } catch {
      throw new Error(
        `AWS created ${name}, but Notation couldn't configure it: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}
