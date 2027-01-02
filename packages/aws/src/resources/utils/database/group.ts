import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { mapToCreatedError } from "src/resources/utils/errors";
import { keepContext } from "src/resources/utils/wait";

/**
 * Creates a parameter group or an option group, and then gives it its
 * settings, which takes another call. If the settings are refused, it deletes
 * the group again, so that the next deploy can create it. Nothing can use the
 * group yet, and a group holds no data.
 *
 * `create` must throw if the group exists, so that only a group of this
 * deploy is deleted.
 */
export async function createGroup(
  name: string,
  context: ResourceOperationContext | undefined,
  steps: {
    create: () => Promise<void>;
    configure: (context: ResourceOperationContext) => Promise<void>;
    remove: () => Promise<void>;
  },
): Promise<void> {
  if (!context?.created) await steps.create();
  try {
    const created = { ...context, created: true };
    await keepContext(created, () => steps.configure(created));
  } catch (error) {
    if (ResourceOperationPendingError.is(error)) throw error;
    try {
      await steps.remove();
    } catch (left) {
      throw mapToCreatedError(
        new Error(
          `${messageOf(error)} Deploy created the group ${name}, and couldn't delete it again: ${messageOf(left)} Delete the group in AWS before you deploy again.`,
          { cause: error },
        ),
      );
    }
    throw error;
  }
}

/** The plain error for a taken name. Deploy would take over a typed one. */
export const groupExists = (kind: string, name: string, cause?: unknown) =>
  new Error(
    `The ${kind} ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the group. Check the group in AWS. Delete it and deploy again only if it is yours and no database uses it, or choose another name.`,
    { cause },
  );

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /[^.]$/,
    "$&.",
  );
