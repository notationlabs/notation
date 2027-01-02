import { errorMetadata } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { mapToStandardError } from "src/resources/utils/errors";
import { resourceArn } from "src/resources/utils/resource-arn";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { athenaClient } from "./client";

/**
 * Whether Athena says that a workgroup, a reservation or a data catalog doesn't
 * exist. It has no code of its own for that, and answers "WorkGroup is not
 * found.", "Reservation with name shop not found" or "DataCatalog shop was not
 * found.". If Athena changes the message, a missing resource is an error, and
 * never the other way round.
 */
export const isMissing = (error: unknown): boolean =>
  errorMetadata(error)?.code === "InvalidRequestException" &&
  /\bnot found\.?$/.test((error as Error).message);

/** Returns what `call` reads, or undefined if it doesn't exist. */
export async function find<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw mapToStandardError(error);
  }
}

/** Returns what `find` found. Throws the error for a missing resource. */
export function found<T>(value: T | undefined, name: string): T {
  if (value === undefined) {
    throw new ResourceNotFoundError(`${name} was not found`);
  }
  return value;
}

/** Makes a call that changes a resource. */
export async function change<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw mapToStandardError(error);
  }
}

type Kind = "workgroup" | "capacity-reservation" | "datacatalog";

const arnOf = (kind: Kind, Name: string) =>
  resourceArn(`arn:{partition}:athena:{region}:{account}:${kind}/{Name}`, {
    Name,
  });

const listTags = (ResourceARN: string) =>
  allTags(async (NextToken) => {
    const output = await athenaClient().listTagsForResource({
      ResourceARN,
      NextToken,
    });
    return {
      tags: tagsOfList(output.Tags, "Key", "Value"),
      next: output.NextToken,
    };
  });

export const readTags = (kind: Kind, name: string): Promise<Tags> =>
  change(async () => listTags(await arnOf(kind, name)));

export const setTags = (kind: Kind, name: string, wanted: Tags) =>
  change(async () => {
    const athena = athenaClient();
    const ResourceARN = await arnOf(kind, name);
    await replaceTags(await listTags(ResourceARN), wanted, {
      untag: (TagKeys) => athena.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        athena.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  });
