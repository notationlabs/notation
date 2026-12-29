import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { PutDatabaseTagsInput } from "@notation/blueprints-cloudflare/d1";
import { accountId } from "src/api/client";
import { d1 } from "src/api/d1";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { inChangeQueue } from "src/resources/change-queue";
import { tagsSchema } from "src/resources/tags";
import { D1Database } from "./d1-database";

type D1DatabaseTagsKey = { AccountId: string; DatabaseId: string };

type D1DatabaseTagsParams = { Tags: Record<string, string> };

export type D1DatabaseTagsSchema = {
  Key: D1DatabaseTagsKey;
  CreateParams: D1DatabaseTagsKey & D1DatabaseTagsParams;
  UpdateParams: D1DatabaseTagsParams;
  ReadResult: {};
};

const d1DatabaseTags = resource<D1DatabaseTagsSchema>({
  type: "cloudflare/d1/D1DatabaseTags",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the tags of a deleted database.
  blocksDeleteOf: [D1Database.type],
});

const d1DatabaseTagsSchema = d1DatabaseTags.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The ID of the database, such as the `DatabaseId` output of a
   * `D1Database`.
   */
  DatabaseId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    // Cloudflare also accepts the ID in upper case and the database's name,
    // but keeps the tags of each apart from the tags of the ID.
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/,
        "DatabaseId must be the ID of a D1 database, which is a UUID in lower case. It can't be the database's name.",
      ),
    ),
  },
  /** All of the database's tags, 1 to 25 of them. Keys are case-sensitive. */
  Tags: {
    propertyType: "param",
    presence: "required",
    value: tagsSchema("A D1 database", "D1DatabaseTags"),
  },
} as const);

const tagsRequest = (key: D1DatabaseTagsKey) => ({
  account_id: key.AccountId,
  resource_id: key.DatabaseId,
});

const putRequest = (
  key: D1DatabaseTagsKey,
  { Tags }: D1DatabaseTagsParams,
): PutDatabaseTagsInput => ({ ...tagsRequest(key), tags: Tags });

// A database without tags has an empty record.
async function getTags(key: D1DatabaseTagsKey) {
  try {
    const { tags, etag } = await d1.getDatabaseTags(tagsRequest(key));
    return { tags, etag, isTagged: Object.keys(tags).length > 0 };
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const alreadyTagged = (key: D1DatabaseTagsKey) =>
  `The D1 database ${key.DatabaseId} in the Cloudflare account ${key.AccountId} already has tags. Put all of the database's tags in one D1DatabaseTags. If you changed the id of the database's D1DatabaseTags, deploy without the resource, then add it with the new id and deploy again. If the tags were set outside notation, delete them and deploy again.`;

/**
 * The tags of a Cloudflare D1 database. An update replaces all of the
 * database's tags, so this resource manages all of them.
 *
 * Create fails when the database already has tags, so tags that were set
 * elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/d1/database-tags` at version 1.1.0.
 */
export const D1DatabaseTags = d1DatabaseTagsSchema.defineOperations({
  // Check first, as the PUT replaces tags that exist. With the ETag of the
  // check, Cloudflare refuses the PUT when the tags changed in between. It can
  // still accept two PUTs with the same ETag that arrive at the same moment, so
  // the change queue keeps apart two D1DatabaseTags for the database.
  create: async (params) => {
    const id = JSON.stringify([
      "d1-database-tags",
      params.AccountId,
      params.DatabaseId,
    ]);
    await inChangeQueue(id, async () => {
      const { etag, isTagged } = await getTags(params);
      if (isTagged) throw new Error(alreadyTagged(params));
      try {
        await d1.putDatabaseTags({
          ...putRequest(params, params),
          "If-Match": etag,
        });
      } catch (error) {
        const known = matchError(error, d1.putDatabaseTags);
        // 1019: the tags changed after the check.
        if (known?.code === "1019") {
          throw new Error(alreadyTagged(params), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    });
  },

  read: async (key) => {
    const { tags, isTagged } = await getTags(key);
    if (!isTagged) {
      throw new ResourceNotFoundError("The D1 database has no tags");
    }
    return { ...key, Tags: tags };
  },

  update: async (key, _patch, params) => {
    try {
      await d1.putDatabaseTags(putRequest(key, params));
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  // Also succeeds when the database has no tags.
  delete: async (key) => {
    try {
      await d1.deleteDatabaseTags(tagsRequest(key));
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type D1DatabaseTagsInstance = InstanceType<typeof D1DatabaseTags>;
