import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";
import {
  bucketTarget,
  s3Error,
  type BucketTarget,
} from "src/resources/s3-request";

// Every bucket has settings such as logging and notifications, which are off
// until someone sets them. S3 has no call that fails if a setting is on, so
// create reads it first.

type Context = ResourceOperationContext | undefined;
type Call<T> = (target: BucketTarget) => Promise<T>;
type MapError = typeof mapToStandardError;

/** A refusal that can end by itself, and what to check if it doesn't. */
export type PassingRefusal = {
  matches: (error: unknown) => boolean;
  advice: string;
};

type Write = {
  Bucket: string;
  context: Context;
  write: Call<unknown>;
  mayPass?: PassingRefusal;
};

/** How often a write waits after a failure that passes, in about 4 minutes. */
const ATTEMPTS = 8;
/** How often it waits for something that may never come, in about a minute. */
const SHORT_ATTEMPTS = 5;

/** Reads a setting. A bucket that is gone has no settings. */
export async function readSetting<T>(
  name: string,
  Bucket: string,
  read: Call<T>,
): Promise<T> {
  const target = await bucketTarget(Bucket);
  try {
    return await read(target);
  } catch (error) {
    const known = s3Error(error);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

/**
 * Turns on a setting of a bucket. Refuses one that is on already, because
 * someone else may have set it. The put can be made again, so a lost answer
 * doesn't fail the create: the next attempt gets `free` in its context, which
 * says that the setting was off before the first put.
 */
export async function createSetting(
  options: Write & { isTaken: Call<boolean>; takenMessage: string },
): Promise<void> {
  const { Bucket, context } = options;
  const target = await bucketTarget(Bucket);
  if (!context?.free) {
    let taken;
    try {
      taken = await options.isTaken(target);
    } catch (error) {
      throw callError(error, options, mapToStandardError);
    }
    // A plain error, because deploy takes over a resource that is reported as
    // existing.
    if (taken) throw new Error(options.takenMessage);
  }
  try {
    await options.write(target);
  } catch (error) {
    const free = awsCallMayHaveTakenEffect(error);
    throw callError(error, options, mapToStandardCreateError, free && { free });
  }
}

/** Changes a setting that an earlier deploy turned on. */
export async function updateSetting(options: Write): Promise<void> {
  try {
    await options.write(await bucketTarget(options.Bucket));
  } catch (error) {
    throw callError(error, options, mapToStandardError);
  }
}

/** Turns a setting off. Succeeds when the bucket is already gone. */
export async function resetSetting(
  Bucket: string,
  write: Call<unknown>,
): Promise<void> {
  try {
    await write(await bucketTarget(Bucket));
  } catch (error) {
    const known = s3Error(error);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

/** Returns an error that makes deploy try again if that can help. */
function callError(
  error: unknown,
  { Bucket, context, mayPass }: Write,
  map: MapError,
  done: ResourceOperationContext | false = false,
): unknown {
  const known = s3Error(error);
  const waits = Number(context?.waits ?? 0);
  const passes = known?.kind === "retry" || awsCallMayHaveTakenEffect(error);
  const refused = mayPass?.matches(error);
  // A new bucket may not be visible to every call yet.
  const short = known?.kind === "not found" || refused;
  if (waits < (passes ? ATTEMPTS : short ? SHORT_ATTEMPTS : 0)) {
    return waiting(
      `S3 to change a setting of the bucket ${Bucket}`,
      context,
      done || {},
    );
  }
  if (!refused) return map(error, { known });
  return new Error(`${(error as Error).message}. ${mayPass!.advice}`, {
    cause: error,
  });
}

/** Says why create refuses a setting. `off` says how to turn it off. */
export const settingTaken = (Bucket: string, setting: string, off: string) =>
  `The S3 bucket ${Bucket} already has ${setting}, and Notation can't confirm that this deployment set it. If you changed the ID of the resource in your code, change it back. Otherwise, copy what you need into your code, ${off} in S3 and deploy again.`;
