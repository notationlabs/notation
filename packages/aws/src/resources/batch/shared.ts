import * as v from "valibot";
import { errorMetadata } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { batchClient } from "src/resources/batch/client";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";

export const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

export const text = v.pipe(v.string(), v.minLength(1));

/** The name of a compute environment, queue or job definition. */
export const nameValue = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/,
    "Expected 1 to 128 letters, digits, hyphens and underscores that start with a letter or digit",
  ),
);

export const batchTagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:).{1,128}$/isu,
        "Expected a tag key of 1 to 128 characters that doesn't start with aws:",
      ),
    ),
    v.pipe(v.string(), v.maxLength(256)),
  ),
  v.maxEntries(50, "Expected at most 50 tags"),
);

/**
 * Returns the error to throw for an error of the create of a named resource.
 * Batch answers a taken name with a conflict that the blueprint doesn't list.
 * The error is a plain one, so that deploy never takes over the resource.
 */
export function createError(error: unknown, kind: string, name: string) {
  if (
    errorMetadata(error)?.status === 409 &&
    /already exists/i.test((error as Error).message)
  ) {
    return new Error(
      `A ${kind} named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the ${kind}. Check it in AWS Batch, and delete it only if it is yours.`,
      { cause: error },
    );
  }
  return mapToStandardCreateError(error);
}

export type Settling = { status?: string; statusReason?: string };

/**
 * Waits while Batch changes a resource. Batch accepts a request first, and
 * reports its failure later as the status INVALID.
 */
export function checkStatus(
  name: string,
  { status, statusReason }: Settling,
  context: ResourceOperationContext | undefined,
): void {
  if (["CREATING", "UPDATING", "DELETING"].includes(status ?? "")) {
    throw waiting(`${name}, which is ${status}`, context);
  }
  if (status === "INVALID") {
    throw new Error(
      `AWS Batch reports that ${name} is INVALID: ${statusReason ?? "no reason given"}. Correct the cause in AWS and deploy again, or delete ${name} in AWS, so that the next deploy creates it again.`,
    );
  }
}

export async function unlessMissing<T>(
  read: Promise<T>,
): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

/**
 * One attempt to delete a compute environment or a queue. Batch only deletes
 * one that is disabled and isn't changing. It is read at each attempt, so a
 * deploy that was interrupted goes on from where it stopped.
 */
export async function deleteDisabled(
  name: string,
  context: ResourceOperationContext | undefined,
  calls: {
    read: () => Promise<(Settling & { state?: string }) | undefined>;
    disable: () => Promise<unknown>;
    delete: () => Promise<unknown>;
  },
): Promise<void> {
  const current = await calls.read();
  if (!current) return;
  const { state, status, statusReason } = current;
  if (status === "INVALID" && context?.deleting) {
    throw new Error(
      `AWS Batch couldn't delete ${name}: ${statusReason ?? "no reason given"}. Correct the cause in AWS and run the command again.`,
    );
  }
  if (["CREATING", "UPDATING", "DELETING"].includes(status ?? "")) {
    throw waiting(`${name}, which is ${status}`, context);
  }
  if (state !== "DISABLED") {
    await calls.disable();
    throw waiting(`AWS Batch to disable ${name}`, context);
  }
  // A read can return VALID for a moment after the delete.
  if (!context?.deleting) await calls.delete();
  throw waiting(`AWS Batch to delete ${name}`, context, { deleting: true });
}

export async function setTags(
  resourceArn: string,
  current: Tags | undefined,
  wanted: Tags | undefined,
): Promise<void> {
  const batch = batchClient();
  try {
    await replaceTags(tagsOfMap(current), wanted ?? {}, {
      untag: (tagKeys) => batch.untagResource({ resourceArn, tagKeys }),
      tag: (tags) => batch.tagResource({ resourceArn, tags }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
