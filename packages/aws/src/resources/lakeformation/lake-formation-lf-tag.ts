// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { orMissing, readOrMissing, remove } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { lakeFormationClient } from "./client";
import { catalogId, tagKey, tagValue } from "./shared";

export type LakeFormationLFTagKey = { CatalogId: string; TagKey: string };

export type LakeFormationLFTagUpdateParams = { TagValues: string[] };

export type LakeFormationLFTagSchema = {
  Key: LakeFormationLFTagKey;
  CreateParams: LakeFormationLFTagKey & LakeFormationLFTagUpdateParams;
  UpdateParams: LakeFormationLFTagUpdateParams;
  ReadResult: {};
};

const lakeFormationLFTag = resource<LakeFormationLFTagSchema>({
  type: "aws/lakeformation/LakeFormationLFTag",
  provider: "@notation/aws/resources/lakeformation",
  deletes: "assignments of the tag and the permissions granted through it",
  untested: true,
  requireCreateResult: true,
  // The blueprint doesn't say how soon a read finds a new tag.
  readLagsCreate: true,
});

const lakeFormationLFTagSchema = lakeFormationLFTag.defineSchema({
  /** The Data Catalog of the tag, which is usually the ID of the account. */
  CatalogId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: catalogId,
  },
  /** In lowercase, as Lake Formation stores it. */
  TagKey: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: tagKey,
  },
  /**
   * The values that the tag can have, in lowercase. Deploy adds values, and
   * refuses to remove one.
   */
  TagValues: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(tagValue),
      v.minLength(1),
      v.maxLength(50),
      v.check(
        (values) => new Set(values).size === values.length,
        "Expected each value once",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. An LF-Tag: a key and the values that
 * databases, tables and columns can have for it. Create fails when the tag
 * exists, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/lakeformation/lf-tag` at version 1.0.0.
 */
export const LakeFormationLFTag = lakeFormationLFTagSchema.defineOperations({
  create: async ({ CatalogId, TagKey, TagValues }) => {
    if (await orMissing(liveValues({ CatalogId, TagKey }))) {
      throw new Error(
        `The catalog ${CatalogId} already has an LF-Tag ${TagKey}, and Notation can't confirm that this deployment created it. Choose another key. If an earlier deploy was interrupted and made this tag, delete it and deploy again.`,
      );
    }
    const lakeFormation = lakeFormationClient();
    try {
      await lakeFormation.createLFTag({ CatalogId, TagKey, TagValues });
    } catch (error) {
      const known = matchError(error, lakeFormation.createLFTag);
      throw mapToStandardCreateError(error, { known });
    }
  },

  // A value that someone else added has no effect on the values of the config,
  // and removing it could remove permissions. So the read leaves it out.
  read: async ({ CatalogId, TagKey }, _context, params) => {
    const live = await liveValues({ CatalogId, TagKey });
    const wanted = params?.TagValues ?? live;
    const found = wanted.filter((value) => live.includes(value));
    return {
      CatalogId,
      TagKey,
      TagValues: found.length > 0 ? found : live,
    };
  },

  update: async ({ CatalogId, TagKey }, _patch, { TagValues }, state) => {
    const live = await liveValues({ CatalogId, TagKey });
    const removed = (state.TagValues ?? []).filter(
      (value) => live.includes(value) && !TagValues.includes(value),
    );
    if (removed.length > 0) {
      throw new Error(
        `Deploy doesn't remove a value of an LF-Tag, because that can remove the permissions that were granted with it. Remove ${removed.map((value) => JSON.stringify(value)).join(", ")} from the LF-Tag ${TagKey} in Lake Formation and deploy again, or put it back in TagValues.`,
      );
    }
    const added = TagValues.filter((value) => !live.includes(value));
    if (added.length === 0) return;
    const lakeFormation = lakeFormationClient();
    try {
      await lakeFormation.updateLFTag({
        CatalogId,
        TagKey,
        TagValuesToAdd: added,
      });
    } catch (error) {
      const known = matchError(error, lakeFormation.updateLFTag);
      throw mapToStandardError(error, { known });
    }
  },

  delete: async ({ CatalogId, TagKey }) => {
    await remove(() =>
      lakeFormationClient().deleteLFTag({ CatalogId, TagKey }),
    );
  },
});

export type LakeFormationLFTagInstance = InstanceType<
  typeof LakeFormationLFTag
>;

async function liveValues(key: LakeFormationLFTagKey): Promise<string[]> {
  const { TagValues } = await readOrMissing("LakeFormationLFTag", () =>
    lakeFormationClient().getLFTag(key),
  );
  return TagValues ?? [];
}
