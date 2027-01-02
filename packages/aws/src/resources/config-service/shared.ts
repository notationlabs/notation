import { ResourceNotFoundError } from "@notation/resource";
import { awsConfigClient } from "src/resources/config-service/client";
import { change, readOrMissing } from "src/resources/utils/calls";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";

/** Reads one resource with a call that returns a list. */
export async function readOnly<T>(
  name: string,
  call: () => Promise<T[] | undefined>,
): Promise<T> {
  const [entry, ...others] = (await readOrMissing(name, call)) ?? [];
  if (others.length > 0) {
    throw new Error(`AWS Config returned more than one ${name} for its name`);
  }
  if (!entry) throw new ResourceNotFoundError(`${name} was not found`);
  return entry;
}

export const takeoverRefusal = (type: string, name: string) =>
  new Error(
    `Refusing to take over an existing ${type} named ${name}. An interrupted deploy can have made it. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
  );

export const beingDeleted = (type: string, name: string) =>
  new Error(
    `AWS Config is still deleting the ${type} ${name}. Deploy again when it is gone.`,
  );

export const keptSetting = (type: string, param: string) =>
  `AWS doesn't document how an update removes ${param} from a ${type}. Set the value that you want instead.`;

export const readTags = (type: string, arn: string | undefined) => {
  const ResourceArn = tagTarget(arn, "ARN");
  return readOrMissing(type, () =>
    allTags(async (NextToken) => {
      const output = await awsConfigClient().listTagsForResource({
        ResourceArn,
        NextToken,
      });
      return {
        tags: tagsOfList(output.Tags, "Key", "Value"),
        next: output.NextToken,
      };
    }),
  );
};

export async function setTags(
  type: string,
  arn: string | undefined,
  wanted: Tags,
): Promise<void> {
  const ResourceArn = tagTarget(arn, "ARN");
  const client = awsConfigClient();
  const current = await readTags(type, arn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        client.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/** Returns undefined unless the text is a JSON object. */
export function parsedJson(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** The order of the members and white space mean nothing to a rule. */
export function sameJson(live: string | undefined, wanted: string): boolean {
  const actual = parsedJson(live || "{}");
  const config = parsedJson(wanted);
  return (
    actual !== undefined &&
    config !== undefined &&
    JSON.stringify(Object.entries(actual).sort(byName)) ===
      JSON.stringify(Object.entries(config).sort(byName))
  );
}

const byName = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a < b ? -1 : 1;
