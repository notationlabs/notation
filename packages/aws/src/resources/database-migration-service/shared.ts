import * as v from "valibot";
import type { ResourceOperationContext } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { change } from "src/resources/utils/calls";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { databaseMigrationServiceClient } from "./client";

export type Context = ResourceOperationContext | undefined;

export const optional = {
  propertyType: "param",
  presence: "optional",
} as const;
export const required = {
  propertyType: "param",
  presence: "required",
} as const;
export const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

export const text = v.pipe(v.string(), v.minLength(1));
export const arn = v.pipe(v.string(), v.regex(/^arn:/, "Expected an ARN"));

const day = "(mon|tue|wed|thu|fri|sat|sun)";
const time = "([01]\\d|2[0-3]):[0-5]\\d";
/** A weekly time in UTC. DMS returns it in lower case. */
export const maintenanceWindowValue = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^${day}:${time}-${day}:${time}$`),
    "Expected a time in UTC of at least 30 minutes, such as sun:03:00-sun:03:30",
  ),
);

/** Up to four addresses. */
export const dnsNameServersValue = v.pipe(
  v.string(),
  v.regex(
    /^[^\s,]+(,[^\s,]+){0,3}$/,
    "Expected one to four addresses with commas between them and no spaces",
  ),
);

/** Returns the config's value if the live one differs only in its case. */
export const inConfigCase = <T>(live: T, config: T): T =>
  typeof live === "string" &&
  typeof config === "string" &&
  live.toLowerCase() === config.toLowerCase()
    ? config
    : live;

/** Whether DMS refused a call because of the state of something. */
export const isStateRefusal = (error: unknown) =>
  matchError(error)?.code === "InvalidResourceStateFault";

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export async function readTags(ResourceArn: string): Promise<Tags> {
  const { TagList } = await change(() =>
    databaseMigrationServiceClient().listTagsForResource({ ResourceArn }),
  );
  return tagsOfList(TagList, "Key", "Value");
}

export async function updateTags(
  ResourceArn: string,
  wanted: Tags = {},
): Promise<void> {
  const dms = databaseMigrationServiceClient();
  const current = await readTags(ResourceArn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => dms.removeTagsFromResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        dms.addTagsToResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

export const keptSetting = (name: string) =>
  `AWS doesn't say how to remove ${name}. Set it to another value instead.`;
