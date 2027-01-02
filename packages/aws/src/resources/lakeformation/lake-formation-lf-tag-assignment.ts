// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  AddLFTagsToResourceOutput,
  GetResourceLFTagsOutput,
} from "@notation/blueprints-aws-lakeformation";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, finishCreate } from "src/resources/utils/finish-create";
import { exactlyOne } from "src/resources/utils/exactly-one";
import { lakeFormationClient } from "./client";
import {
  catalogId,
  columnNames,
  glueName,
  inGroups,
  tagKey,
  tagValue,
  targetText,
  withCatalog,
  withColumns,
} from "./shared";

type AssignmentTarget = {
  Database?: { Name: string };
  Table?: { DatabaseName: string; Name: string };
  TableWithColumns?: {
    DatabaseName: string;
    Name: string;
    ColumnNames: string[];
  };
};

export type LakeFormationLFTagAssignmentKey = {
  CatalogId: string;
  Resource: AssignmentTarget;
};

export type LakeFormationLFTagAssignmentUpdateParams = {
  LFTags: Record<string, string>;
};

export type LakeFormationLFTagAssignmentSchema = {
  Key: LakeFormationLFTagAssignmentKey;
  CreateParams: LakeFormationLFTagAssignmentKey &
    LakeFormationLFTagAssignmentUpdateParams;
  UpdateParams: LakeFormationLFTagAssignmentUpdateParams;
  ReadResult: {};
};

const TYPE = "LakeFormationLFTagAssignment";

const lakeFormationLFTagAssignment =
  resource<LakeFormationLFTagAssignmentSchema>({
    type: "aws/lakeformation/LakeFormationLFTagAssignment",
    provider: "@notation/aws/resources/lakeformation",
    deletes: false,
    untested: true,
    // AddLFTagsToResource changes the value of a tag, whoever assigned it.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new assignment.
    readLagsCreate: true,
  });

const lakeFormationLFTagAssignmentSchema =
  lakeFormationLFTagAssignment.defineSchema({
    /** The catalog of the tags and the resource, in the account of the tags. */
    CatalogId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: catalogId,
    },
    /** One `Database`, one `Table`, or columns in `TableWithColumns`. */
    Resource: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.strictObject({
          Database: v.optional(v.strictObject({ Name: glueName })),
          Table: v.optional(
            v.strictObject({ DatabaseName: glueName, Name: glueName }),
          ),
          TableWithColumns: v.optional(
            v.strictObject({
              DatabaseName: glueName,
              Name: glueName,
              ColumnNames: columnNames,
            }),
          ),
        }),
        exactlyOne<AssignmentTarget>("Database", "Table", "TableWithColumns"),
      ) as v.GenericSchema<AssignmentTarget>,
    },
    /**
     * The value of each LF-Tag, by the key of the tag. Deploy leaves the other
     * tags of the resource alone.
     */
    LFTags: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.record(tagKey, tagValue),
        v.minEntries(1),
        v.maxEntries(50),
      ),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The LF-Tags that are assigned directly to
 * a database, a table or columns. Create fails when the resource has one of the
 * tags, and deploy doesn't take it over. Delete removes only the tags that
 * still have the value of this resource.
 *
 * Follows the blueprint `aws/lakeformation/lf-tag-assignment` at version 1.0.0.
 */
export const LakeFormationLFTagAssignment =
  lakeFormationLFTagAssignmentSchema.defineOperations({
    create: async ({ LFTags, ...key }, context) => {
      // Without the resource, the call below fails with the error of AWS.
      const places = (await orMissing(assignedTags(key))) ?? [];
      const taken = Object.keys(LFTags).filter((tag) =>
        places.some((place) => tag in place.tags),
      );
      if (taken.length > 0) {
        throw new Error(
          `${nameOf(key)} already has the LF-Tags ${taken.join(", ")}, and Notation can't confirm that this deployment assigned them. Remove these tags from it in Lake Formation and deploy again, or leave them out of LFTags.`,
        );
      }
      const lakeFormation = lakeFormationClient();
      let failures: string[];
      try {
        failures = failuresOf(
          await lakeFormation.addLFTagsToResource(request(key, LFTags)),
        );
      } catch (error) {
        const known = matchError(error, lakeFormation.addLFTagsToResource);
        throw mapToStandardCreateError(error, { known });
      }
      if (failures.length === 0) return;
      const problem = new Error(
        `Lake Formation couldn't assign some LF-Tags to ${nameOf(key)}. ${failures.join(" ")}`,
      );
      if (failures.length >= Object.keys(LFTags).length) throw problem;
      // Deploy has to record the tags that are assigned now.
      await finishCreate(TYPE, nameOf(key), context, async () => {
        throw problem;
      });
    },

    read: async (key, _context, params) => {
      checkCreated(TYPE, nameOf(key));
      const places = await assignedTags(key);
      const wanted =
        params?.LFTags ?? Object.assign({}, ...places.map(({ tags }) => tags));
      const LFTags: Record<string, string> = {};
      for (const [tag, value] of Object.entries<string>(wanted)) {
        const other = places.find(({ tags }) => tags[tag] !== value);
        const live = other ? other.tags[tag] : value;
        if (live !== undefined) LFTags[tag] = live;
      }
      const none = places.every(({ tags }) =>
        Object.keys(wanted).every((tag) => !(tag in tags)),
      );
      if (none) throw new ResourceNotFoundError(`${TYPE} was not found`);
      return { ...key, LFTags };
    },

    update: async (key, _patch, { LFTags }, state) => {
      const places = await assignedTags(key);
      const recorded = state.LFTags ?? {};
      const changed = Object.entries(LFTags).filter(([tag, value]) =>
        places.some(({ tags }) => tags[tag] !== value),
      );
      const taken = changed.filter(
        ([tag]) => !(tag in recorded) && places.some(({ tags }) => tag in tags),
      );
      if (taken.length > 0) {
        throw new Error(
          `${nameOf(key)} already has other values of the LF-Tags ${taken.map(([tag]) => tag).join(", ")}, which deploy didn't assign. Remove these tags from it in Lake Formation and deploy again, or leave them out of LFTags.`,
        );
      }
      if (changed.length > 0) {
        const lakeFormation = lakeFormationClient();
        let failures: string[];
        try {
          failures = failuresOf(
            await lakeFormation.addLFTagsToResource(
              request(key, Object.fromEntries(changed)),
            ),
          );
        } catch (error) {
          const known = matchError(error, lakeFormation.addLFTagsToResource);
          throw mapToStandardError(error, { known });
        }
        if (failures.length > 0) {
          throw new Error(
            `Lake Formation couldn't assign some LF-Tags to ${nameOf(key)}. ${failures.join(" ")}`,
          );
        }
      }
      // The new tags come first, so that the resource isn't without both.
      const removed = Object.entries(recorded).filter(
        ([tag]) => !(tag in LFTags),
      );
      await unassign(key, places, Object.fromEntries(removed));
    },

    delete: async (key, state) => {
      const places = await orMissing(assignedTags(key));
      if (places) await unassign(key, places, state.LFTags ?? {});
    },
  });

export type LakeFormationLFTagAssignmentInstance = InstanceType<
  typeof LakeFormationLFTagAssignment
>;

/** The tags of a database, of a table, or of one column. */
type Place = { column?: string; tags: Record<string, string> };

const nameOf = ({ CatalogId, Resource }: LakeFormationLFTagAssignmentKey) =>
  targetText(Resource, CatalogId);

const request = (
  { CatalogId, Resource }: LakeFormationLFTagAssignmentKey,
  tags: Record<string, string>,
) => ({
  CatalogId,
  Resource: withCatalog(Resource, CatalogId),
  LFTags: Object.entries(tags).map(([TagKey, value]) => ({
    CatalogId,
    TagKey,
    TagValues: [value],
  })),
});

const failuresOf = ({ Failures }: Partial<AddLFTagsToResourceOutput>) =>
  (Failures ?? []).map(
    ({ LFTag, Error: error }) =>
      `${LFTag?.TagKey}: ${error?.ErrorCode} ${error?.ErrorMessage ?? ""}`,
  );

const byKey = (
  list: GetResourceLFTagsOutput["LFTagOnDatabase"] | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    (list ?? []).map(({ TagKey, TagValues }) => [TagKey, TagValues[0] ?? ""]),
  );

/** Returns the tags that are assigned directly, without the inherited ones. */
async function assignedTags({
  CatalogId,
  Resource,
}: LakeFormationLFTagAssignmentKey): Promise<Place[]> {
  const live: Partial<GetResourceLFTagsOutput> = await readOrMissing(TYPE, () =>
    lakeFormationClient().getResourceLFTags({
      CatalogId,
      Resource: withCatalog(Resource, CatalogId),
      ShowAssignedLFTags: true,
    }),
  );
  if (Resource.Database) return [{ tags: byKey(live.LFTagOnDatabase) }];
  if (Resource.Table) return [{ tags: byKey(live.LFTagsOnTable) }];
  return (Resource.TableWithColumns?.ColumnNames ?? []).map((column) => ({
    column,
    tags: byKey(
      live.LFTagsOnColumns?.find(({ Name }) => Name === column)?.LFTags,
    ),
  }));
}

/** Removes the tags that still have the given value. */
async function unassign(
  key: LakeFormationLFTagAssignmentKey,
  places: Place[],
  tags: Record<string, string>,
): Promise<void> {
  const groups = inGroups(places, ({ tags: live }) => {
    const own = Object.entries(tags).filter(
      ([tag, value]) => live[tag] === value,
    );
    return own.length > 0 ? Object.fromEntries(own) : undefined;
  });
  for (const { request: own, columns } of groups) {
    const Resource = withColumns(key.Resource, columns);
    const lakeFormation = lakeFormationClient();
    let failures: string[];
    try {
      failures = failuresOf(
        await lakeFormation.removeLFTagsFromResource(
          request({ ...key, Resource }, own),
        ),
      );
    } catch (error) {
      const known = matchError(error, lakeFormation.removeLFTagsFromResource);
      if (known?.kind === "not found") continue;
      throw mapToStandardError(error, { known });
    }
    if (failures.length > 0) {
      throw new Error(
        `Lake Formation couldn't remove some LF-Tags from ${nameOf(key)}. ${failures.join(" ")}`,
      );
    }
  }
}
