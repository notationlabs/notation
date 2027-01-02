import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { replaceTags, tagList, type Tags } from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";

export const tagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:)./is,
        "Expected a tag key that isn't empty and doesn't start with aws:",
      ),
    ),
    v.string(),
  ),
  v.maxEntries(50, "Expected at most 50 tags"),
);

/** Makes a read. Throws the error for a missing resource if EC2 can't find it. */
export async function readOrMissing<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

/** Returns the one resource that a read by ID finds. */
export async function readOne<T>(
  name: string,
  call: () => Promise<readonly T[] | undefined>,
): Promise<T> {
  const [entry] = (await readOrMissing(name, call)) ?? [];
  if (!entry) throw new ResourceNotFoundError(`${name} was not found`);
  return entry;
}

/** Makes a call that removes something. Succeeds when it is already gone. */
export async function remove(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

export async function setTags(
  id: string,
  current: Tags,
  wanted: Tags,
): Promise<void> {
  const ec2 = ec2Client();
  try {
    await replaceTags(current, wanted, {
      // Without a value, EC2 removes the tag whatever its value is.
      untag: (keys) =>
        ec2.deleteTags({
          Resources: [id],
          Tags: keys.map((Key) => ({ Key })),
        }),
      tag: (tags) =>
        ec2.createTags({
          Resources: [id],
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Whether EC2 might find the ID of the call later. It can report a new resource
 * as not found for a while. An ID that is wrong fails after about a minute.
 */
const canAppear = (
  error: unknown,
  context: ResourceOperationContext | undefined,
) =>
  (ResourceNotFoundError.is(error) ||
    matchError(error)?.kind === "not found") &&
  Number(context?.waits ?? 0) < 5;

/**
 * Returns the error to throw for an error of the call that creates a resource.
 * A conflict stays a plain error, so that deploy never takes over a resource.
 */
export function createError(
  error: unknown,
  context: ResourceOperationContext | undefined,
): unknown {
  const known = matchError(error);
  if (known?.kind === "already exists") return error;
  if (canAppear(error, context)) {
    return waiting("EC2 to find a resource that this one needs", context);
  }
  return mapToStandardCreateError(error, { known });
}

/**
 * Configures a resource that the create has just made. EC2 assigned its ID, so
 * a later deploy couldn't find it. The next attempt therefore gets the ID in
 * its context. A refusal deletes the new resource, and so does a read that
 * still can't find it after the last wait.
 */
export async function configureNew(
  id: string,
  context: ResourceOperationContext | undefined,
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
      canAppear(error, context) ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`EC2 to configure ${id}`, context, { id });
    }
    // Not a refusal by EC2, such as a run that lost its hold on the deployment.
    if (!errorMetadata(error) && !ResourceNotFoundError.is(error)) throw error;
    try {
      await calls.delete();
    } catch {
      throw new Error(
        `EC2 created ${id}, but Notation couldn't configure it: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** The ID of the resource that an earlier attempt of this create made. */
export const createdId = (context: ResourceOperationContext | undefined) =>
  typeof context?.id === "string" ? context.id : undefined;
