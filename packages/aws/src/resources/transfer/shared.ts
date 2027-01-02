import * as v from "valibot";
import { errorMetadata } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { change } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import type { DescribeUserOutput } from "@notation/blueprints-aws-transfer";
import { transferFamilyClient } from "./client";

export const serverId = v.pipe(
  v.string(),
  v.regex(
    /^s-[0-9a-f]{17}$/,
    "Expected the ID of a server, such as s-0123456789abcdef0",
  ),
);

export const roleArn = v.pipe(
  v.string(),
  v.maxLength(2048),
  v.regex(/^arn:.*role\/\S+$/, "Expected the ARN of an IAM role"),
);

export const userName = v.pipe(
  v.string(),
  v.regex(
    /^\w[\w@.-]{2,99}$/,
    "Expected 3 to 100 letters, digits and _ @ . -, with a letter, digit or _ first",
  ),
);

/**
 * Whether AWS says that a server, a user, a key or a web app doesn't exist. The
 * blueprints expect the status 404 with this code, but AWS answers with 400, so
 * only the code counts.
 */
const isMissing = (error: unknown): boolean =>
  errorMetadata(error)?.code === "ResourceNotFoundException";

/** Makes a read. Throws the error for a missing resource if AWS can't find it. */
export async function readOrMissing<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

/** Makes a call that removes something. Succeeds when it is already gone. */
export async function remove(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
  }
}

export type UserKey = { ServerId: string; UserName: string };

export const describeUser = async (
  { ServerId, UserName }: UserKey,
  /** The resource that is missing without the user. */
  name = "TransferFamilyUser",
): Promise<DescribeUserOutput["User"]> =>
  (
    await readOrMissing(name, () =>
      transferFamilyClient().describeUser({ ServerId, UserName }),
    )
  ).User;

type LiveTags = Parameters<typeof tagsOfList<"Key", "Value">>[0];

export const tagsOf = (live: { Tags?: LiveTags }): Tags =>
  tagsOfList(live.Tags, "Key", "Value");

/** Makes the tags of what a read returned equal to `wanted`. */
export const setTags = (
  live: { Arn?: string; Tags?: LiveTags },
  wanted: Tags = {},
) =>
  change(async () => {
    const transferFamily = transferFamilyClient();
    const Arn = tagTarget(live.Arn, "Arn");
    await replaceTags(tagsOf(live), wanted, {
      untag: (TagKeys) => transferFamily.untagResource({ Arn, TagKeys }),
      tag: (tags) =>
        transferFamily.tagResource({
          Arn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  });
