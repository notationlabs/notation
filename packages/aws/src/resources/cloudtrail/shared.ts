import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { cloudTrailClient } from "src/resources/cloudtrail/client";
import * as calls from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

const conditions = v.optional(
  v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.minLength(1)),
);

/** The events to record. An event counts if it matches one of the selectors. */
export const advancedEventSelectorsValue = v.pipe(
  v.array(
    v.strictObject({
      /** Constraint: 0 to 1000 characters */
      Name: v.optional(v.pipe(v.string(), v.maxLength(1000))),
      /** The conditions, which an event has to match all of. */
      FieldSelectors: v.pipe(
        v.array(
          v.strictObject({
            /** The field of the event, such as `eventCategory` or `resources.type`. */
            Field: v.pipe(v.string(), v.minLength(1), v.maxLength(1000)),
            Equals: conditions,
            StartsWith: conditions,
            EndsWith: conditions,
            NotEquals: conditions,
            NotStartsWith: conditions,
            NotEndsWith: conditions,
          }),
        ),
        v.minLength(1),
      ),
    }),
  ),
  v.minLength(1),
);

/**
 * CloudTrail also takes the ID of a key or an alias, but deploy compares the
 * config with the key that CloudTrail returns.
 */
export const kmsKeyArnValue = v.pipe(
  v.string(),
  v.regex(
    /^arn:[\w-]+:kms:[\w-]+:\d{12}:key\/[\w-]+$/,
    "Expected the ARN of a KMS key, not its ID or an alias",
  ),
);

const MISSING = ["TrailNotFoundException", "EventDataStoreNotFoundException"];
const RETRY = ["ConflictException", "ThrottlingException"];

/**
 * Makes a call, and knows some errors by their code alone. AWS documents two
 * HTTP statuses for each of them, and the blueprint matches only one.
 */
async function byCode<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const metadata = errorMetadata(error);
    const code = metadata && "code" in metadata ? metadata.code : undefined;
    if (matchError(error) || typeof code !== "string") throw error;
    if (MISSING.includes(code)) {
      throw new ResourceNotFoundError((error as Error).message, {
        cause: error,
      });
    }
    throw RETRY.includes(code)
      ? mapToStandardError(error, { known: { kind: "retry" } })
      : error;
  }
}

/** `readOrMissing`, `change` and `remove` for calls of CloudTrail. */
export const readOrMissing = <T>(name: string, call: () => Promise<T>) =>
  calls.readOrMissing(name, () => byCode(call));

export const change = <T>(call: () => Promise<T>) =>
  calls.change(() => byCode(call));

export const remove = (call: () => Promise<unknown>) =>
  calls.orMissing(calls.remove(() => byCode(call)));

export const readTags = (name: string, arn: string): Promise<Tags> =>
  readOrMissing(name, () =>
    allTags(async (NextToken) => {
      const output = await cloudTrailClient().listTags({
        ResourceIdList: [arn],
        NextToken,
      });
      const own = output.ResourceTagList?.find(
        ({ ResourceId }) => ResourceId === arn,
      );
      return {
        tags: tagsOfList(own?.TagsList, "Key", "Value"),
        next: output.NextToken,
      };
    }),
  );

export async function setTags(
  name: string,
  arn: string,
  wanted: Tags,
): Promise<void> {
  const client = cloudTrailClient();
  const current = await readTags(name, arn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (keys) =>
        client.removeTags({
          ResourceId: arn,
          TagsList: keys.map((Key) => ({ Key })),
        }),
      tag: (tags) =>
        client.addTags({
          ResourceId: arn,
          TagsList: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/**
 * Makes the call that creates a resource. CloudTrail refuses a name that is
 * taken. That stays a plain error, so that deploy never takes over a resource.
 */
export async function create<T>(
  kind: string,
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await byCode(call);
  } catch (error) {
    const known = matchError(error);
    throw known?.kind === "already exists"
      ? takeoverRefusal(kind, name, error)
      : mapToStandardCreateError(error, { known });
  }
}

const takeoverRefusal = (kind: string, name: string, cause: unknown) =>
  new Error(
    `Refusing to take over an existing ${kind} named ${name}. An interrupted deploy can have made it. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
    { cause },
  );
