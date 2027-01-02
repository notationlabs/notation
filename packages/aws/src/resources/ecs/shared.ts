import { matchError } from "@notation/blueprints-core";
import * as v from "valibot";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { ecsClient } from "./client";

// What ECSCapacityProvider and ECSTaskSet share.

export const text = v.pipe(v.string(), v.minLength(1));

export const arn = v.pipe(v.string(), v.regex(/^arn:/, "Expected an ARN"));

export const whole = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type Failure = { arn?: string; reason?: string; detail?: string };

/**
 * Returns the entries of a describe call, or undefined when what they belong
 * to doesn't exist. Throws for an entry that ECS couldn't read for a reason
 * other than that it is missing.
 */
export async function described<Entry>(
  describe: () => Promise<{ entries?: Entry[]; failures?: Failure[] }>,
): Promise<Entry[] | undefined> {
  let answer: { entries?: Entry[]; failures?: Failure[] };
  try {
    answer = await describe();
  } catch (error) {
    const known = matchError(error);
    // A service that isn't active is deleted, with everything in it.
    if (
      known?.kind === "not found" ||
      known?.code === "ServiceNotActiveException"
    ) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
  const failure = answer.failures?.find(({ reason }) => reason !== "MISSING");
  if (failure) {
    throw new Error(
      `ECS couldn't read ${failure.arn}: ${failure.reason} ${failure.detail ?? ""}`,
    );
  }
  return answer.entries ?? [];
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  resourceArn: string,
  live: { key?: string; value?: string }[] | undefined,
  wanted: Tags = {},
): Promise<void> {
  const ecs = ecsClient();
  try {
    await replaceTags(tagsOfList(live, "key", "value"), wanted, {
      untag: (tagKeys) => ecs.untagResource({ resourceArn, tagKeys }),
      tag: (tags) =>
        ecs.tagResource({
          resourceArn,
          tags: tagList(tags, "key", "value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
