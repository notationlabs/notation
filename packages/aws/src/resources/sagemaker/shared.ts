import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  ResourceDeletionRefusedError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { sageMakerClient } from "./client";

export type Context = ResourceOperationContext | undefined;

/** How often a resource can look unchanged after the call that changes it. */
export const STALE_READS = 3;

/**
 * Like `waiting`, but waits longer after the first ten attempts, because
 * SageMaker can need an hour to shift the traffic of an endpoint.
 */
export function waitingLong(
  reason: string,
  context: Context,
  done: ResourceOperationContext = {},
): ResourceOperationPendingError {
  const error = waiting(reason, context, done);
  return Number(context?.waits ?? 0) < 10
    ? error
    : new ResourceOperationPendingError(error.message, {
        retryAfterMs: 180_000,
        callbackContext: error.callbackContext,
      });
}

/** How many waits have passed since the one whose number `name` has. */
export const waitsSince = (context: Context, name: string) =>
  Number(context?.waits ?? 0) - Number(context?.[name] ?? 0);

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const isValidationError = (error: unknown) =>
  ["ValidationException", "ValidationError"].includes(
    String((error as { code?: unknown } | null)?.code),
  );

type NamePage = {
  names: readonly (string | undefined)[];
  next: string | undefined;
};

/**
 * Describes a resource. Returns undefined if it doesn't exist.
 *
 * For some resources, SageMaker answers with the same validation error for a
 * missing name as for a bad request. `page` then lists the names that contain
 * this one, and only a name that isn't there counts as missing. Otherwise an
 * error could make deploy create the resource again.
 */
export async function findLive<T>(
  describe: () => Promise<T>,
  list?: {
    name: string;
    page: (token: string | undefined) => Promise<NamePage>;
  },
): Promise<T | undefined> {
  try {
    return await describe();
  } catch (error) {
    const known = matchError(error);
    if (known?.code === "ResourceNotFound") return undefined;
    if (list && isValidationError(error) && !(await isListed(list))) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

async function isListed({
  name,
  page,
}: {
  name: string;
  page: (token: string | undefined) => Promise<NamePage>;
}): Promise<boolean> {
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    let result: NamePage;
    try {
      result = await page(token);
    } catch (error) {
      throw mapToStandardError(error);
    }
    // Endpoint names are unique whatever their case.
    if (result.names.some((n) => n?.toLowerCase() === name.toLowerCase())) {
      return true;
    }
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error(`SageMaker listed the same page again for ${name}`);
    }
    if (token) tokens.add(token);
  } while (token);
  return false;
}

/** Makes the call that creates a resource, unless it exists already. */
export async function createNew<T>(
  name: string,
  find: () => Promise<unknown>,
  create: () => Promise<T>,
): Promise<T> {
  if (await find()) {
    throw new Error(
      `Refusing to take over ${name}, which exists already. Choose another name.`,
    );
  }
  try {
    return await create();
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
}

export type LiveState = { status?: string; reason?: string };

const because = (reason: string | undefined) => (reason ? ` ${reason}` : "");

/** Waits while a resource changes. Throws the reason if the change failed. */
export function checkSettled(
  name: string,
  { status, reason }: LiveState,
  { changing, failed }: { changing: string[]; failed: string[] },
  context: Context,
): void {
  if (status === undefined) return;
  if (failed.includes(status)) {
    throw new Error(
      `SageMaker reports ${status} for ${name}.${because(reason)} Fix the cause, then deploy again. If the resource was never ready, delete it in SageMaker first.`,
    );
  }
  if (changing.includes(status)) {
    throw waitingLong(`${name}, which is ${status}`, context);
  }
}

/** Throws the error for a call that deletes a resource. */
function deletionError(name: string, error: unknown, advice: string) {
  const known = matchError(error);
  return known?.kind === "refused"
    ? new ResourceDeletionRefusedError(
        `SageMaker refused to delete ${name}: ${messageOf(error)} ${advice}`,
        { cause: error },
      )
    : mapToStandardError(error, { known });
}

/** Deletes a resource that is gone when the call returns. */
export async function deleteNow(
  name: string,
  find: () => Promise<unknown>,
  remove: () => Promise<unknown>,
  advice = "",
): Promise<void> {
  if (!(await find())) return;
  try {
    await remove();
  } catch (error) {
    if (matchError(error)?.code === "ResourceNotFound") return;
    throw deletionError(name, error, advice);
  }
}

/**
 * Deletes a resource, and waits until it is gone. Never sends an accepted
 * delete twice.
 */
export async function deleteAndWait(
  name: string,
  context: Context,
  calls: {
    /** Returns undefined if the resource doesn't exist. */
    find: () => Promise<LiveState | undefined>;
    /** The states in which SageMaker doesn't accept a delete yet. */
    changing: readonly string[];
    /** Makes a call that the delete needs first. It throws to wait. */
    prepare?: (live: LiveState) => Promise<void>;
    remove: () => Promise<unknown>;
    /** What a person can do if SageMaker refuses the delete. */
    advice?: string;
  },
): Promise<void> {
  await keepContext(context, async () => {
    let live: LiveState | undefined;
    try {
      live = await calls.find();
    } catch (error) {
      // The lists can still have a resource that SageMaker has just deleted.
      if (context?.deletedAt === undefined || !isValidationError(error)) {
        throw error;
      }
      throw waitingLong(`SageMaker to delete ${name}`, context);
    }
    if (!live) return;
    const status = live.status ?? "";
    if (status === "Deleting") {
      throw waitingLong(`SageMaker to delete ${name}`, context, {
        deletedAt: context?.deletedAt ?? Number(context?.waits ?? 0),
      });
    }
    if (context?.deletedAt !== undefined) {
      if (waitsSince(context, "deletedAt") > STALE_READS) {
        throw new Error(
          `SageMaker accepted the delete of ${name}, but reports ${status || "no state"} for it.${because(live.reason)} Check it in the SageMaker console before you try again.`,
        );
      }
      throw waitingLong(`SageMaker to delete ${name}`, context);
    }
    if (calls.changing.includes(status)) {
      throw waitingLong(`${name}, which is ${status}`, context);
    }
    await calls.prepare?.(live);
    try {
      await calls.remove();
    } catch (error) {
      if (matchError(error)?.code === "ResourceNotFound") return;
      throw deletionError(name, error, calls.advice ?? "");
    }
    throw waitingLong(`SageMaker to delete ${name}`, context, {
      deletedAt: Number(context?.waits ?? 0),
    });
  });
}

export async function readTags(arn: string | undefined): Promise<Tags> {
  const ResourceArn = tagTarget(arn, "ARN");
  const sageMaker = sageMakerClient();
  try {
    return await allTags(async (NextToken) => {
      const output = await sageMaker.listTags({ ResourceArn, NextToken });
      return {
        tags: tagsOfList(output.Tags, "Key", "Value"),
        next: output.NextToken,
      };
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  arn: string | undefined,
  wanted: Tags = {},
): Promise<void> {
  const ResourceArn = tagTarget(arn, "ARN");
  const current = await readTags(arn);
  const sageMaker = sageMakerClient();
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) => sageMaker.deleteTags({ ResourceArn, TagKeys }),
      tag: (tags) =>
        sageMaker.addTags({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Whether a patch changes more than the tags. */
export const changesSettings = (patch: object) =>
  Object.keys(patch).some((name) => name !== "Tags");

/** Why deploy refuses a change of a param that SageMaker can't change. */
export const fixedParam = (resource: string, name: string) => () =>
  `SageMaker can't change ${name} of ${resource}. Set ${name} back, or declare another one with its own ID and name.`;

/** Why deploy refuses to remove a setting. */
export const keptSetting = (name: string) =>
  `It isn't known whether SageMaker keeps ${name} when an update leaves it out. Set ${name} to the value that you want instead of removing it.`;

export const tagsParam = {
  propertyType: "param",
  presence: "optional",
  value: v.record(v.string(), v.string()),
  default: {},
} as const;

export const text = v.pipe(v.string(), v.minLength(1));

/** The names of most SageMaker resources. */
export const resourceName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9](-*[a-zA-Z0-9]){0,62}$/,
    "Expected 1 to 63 letters, digits and hyphens, with a letter or digit at each end",
  ),
);

export const whole = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

/** Whether a URL has no password or token that the state would then store. */
function hasNoCredentials(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return !url.username && !url.password && !url.search && !url.hash;
}

/** An HTTPS URL without credentials, because the state stores it as text. */
export const plainUrl = v.pipe(
  v.string(),
  v.regex(/^https:\/\//, "Expected a URL that starts with https://"),
  v.check(
    hasNoCredentials,
    "Expected a URL without a user name, a password or a query, because the state would store them as plain text. Put the credentials in AWS Secrets Manager",
  ),
);
