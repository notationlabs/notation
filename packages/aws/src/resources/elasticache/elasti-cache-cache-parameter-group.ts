// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { DescribeCacheParameterGroupsOutput } from "@notation/blueprints-aws-elasticache";
import type { CacheParameterGroup } from "@notation/blueprints-aws-elasticache/cache-parameter-group";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { tagList, tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { elastiCacheClient } from "./client";
import {
  cacheName,
  readTags,
  sendChange,
  unlessMissing,
  waitIfBusy,
  writeTags,
} from "./shared";

export type ElastiCacheCacheParameterGroupKey = {
  CacheParameterGroupName: string;
};

export type ElastiCacheCacheParameterGroupUpdateParams = {
  Parameters?: Record<string, string>;
  Tags?: Tags;
};

export type ElastiCacheCacheParameterGroupSchema = {
  Key: ElastiCacheCacheParameterGroupKey;
  CreateParams: ElastiCacheCacheParameterGroupKey &
    ElastiCacheCacheParameterGroupUpdateParams & {
      CacheParameterGroupFamily: string;
      Description: string;
    };
  UpdateParams: ElastiCacheCacheParameterGroupUpdateParams;
  ReadResult: { ARN: string };
};

const elastiCacheCacheParameterGroup =
  resource<ElastiCacheCacheParameterGroupSchema>({
    type: "aws/elasticache/ElastiCacheCacheParameterGroup",
    provider: "@notation/aws/resources/elasticache",
    deletes: false,
    requireCreateResult: true,
  });

const elastiCacheCacheParameterGroupSchema =
  elastiCacheCacheParameterGroup.defineSchema({
    CacheParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: cacheName(255),
    },
    /** The engine and its major version, such as `valkey8`. */
    CacheParameterGroupFamily: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    Description: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /**
     * The value of each parameter that differs from the default of the family.
     * Deploy resets every other parameter to its default.
     */
    Parameters: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.pipe(v.string(), v.minLength(1)), v.string()),
      default: {},
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.string(), v.string()),
      default: {},
    },
    ARN: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
  } as const);

/**
 * A group of engine parameters for the nodes of clusters and replication
 * groups. Create fails when a group has the name, and deploy doesn't take it
 * over. ElastiCache refuses to delete a group that a cache uses.
 *
 * Follows the blueprint `aws/elasticache/cache-parameter-group` at version 1.0.0.
 */
export const ElastiCacheCacheParameterGroup =
  elastiCacheCacheParameterGroupSchema.defineOperations({
    create: async (params, context) => {
      const { CacheParameterGroupName, Parameters = {} } = params;
      const elastiCache = elastiCacheClient();
      // The context says that an earlier attempt of this create made the group.
      if (!context?.created) {
        if (await unlessMissing(readGroup(CacheParameterGroupName))) {
          throw new Error(
            `Refusing to take over an existing cache parameter group named ${CacheParameterGroupName}. Choose another name, or delete the group if it is yours and no cache uses it.`,
          );
        }
        try {
          await elastiCache.createCacheParameterGroup({
            CacheParameterGroupName,
            CacheParameterGroupFamily: params.CacheParameterGroupFamily,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          const known = matchError(
            error,
            elastiCache.createCacheParameterGroup,
          );
          // Deploy takes over a resource that is reported as existing.
          if (known?.kind === "already exists") throw error;
          throw mapToStandardCreateError(error, { known });
        }
      }
      try {
        await setParameters(CacheParameterGroupName, Parameters);
      } catch (error) {
        const busy = waitIfBusy(
          `the cache parameter group ${CacheParameterGroupName}`,
          context,
          error,
          { created: true },
        );
        if (busy) throw busy;
        if (
          matchError(error)?.kind === "retry" ||
          awsCallMayHaveTakenEffect(error)
        ) {
          throw waiting(
            `ElastiCache to set the parameters of the new group ${CacheParameterGroupName}`,
            context,
            { created: true },
          );
        }
        throw await undoCreate(CacheParameterGroupName, error);
      }
    },

    // The family and the description can't change, so they are left out.
    read: async ({ CacheParameterGroupName }) => {
      const { ARN } = await readGroup(CacheParameterGroupName);
      return {
        CacheParameterGroupName,
        ARN,
        Parameters: await readParameters(CacheParameterGroupName),
        Tags: await readTags(tagTarget(ARN, "ARN")),
      };
    },

    update: async (
      { CacheParameterGroupName },
      patch,
      params,
      _state,
      context,
    ) =>
      keepContext(context, async () => {
        if ("Parameters" in patch) {
          const wanted = params.Parameters ?? {};
          const current = await readParameters(CacheParameterGroupName);
          await sendChange(
            `the cache parameter group ${CacheParameterGroupName}`,
            context,
            async () => {
              await resetParameters(
                CacheParameterGroupName,
                Object.keys(current).filter(
                  (name) => !Object.hasOwn(wanted, name),
                ),
              );
              await setParameters(
                CacheParameterGroupName,
                Object.fromEntries(
                  Object.entries(wanted).filter(
                    ([name, value]) => current[name] !== value,
                  ),
                ),
              );
            },
          );
        }
        if ("Tags" in patch) {
          const { ARN } = await readGroup(CacheParameterGroupName);
          await writeTags(
            `the cache parameter group ${CacheParameterGroupName}`,
            context,
            ARN,
            params.Tags,
          );
        }
      }),

    delete: async ({ CacheParameterGroupName }, _state, context) => {
      const elastiCache = elastiCacheClient();
      try {
        await elastiCache.deleteCacheParameterGroup({
          CacheParameterGroupName,
        });
      } catch (error) {
        const known = matchError(error, elastiCache.deleteCacheParameterGroup);
        if (known?.kind === "not found") return;
        // The same code says that a cache uses the group, which can last.
        if (messageOf(error).includes("being modified")) {
          const busy = waitIfBusy(
            `the cache parameter group ${CacheParameterGroupName}`,
            context,
            error,
          );
          if (busy) throw busy;
        }
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `ElastiCache refused to delete the cache parameter group ${CacheParameterGroupName}: ${messageOf(error)} Give the caches that use it another group, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },
  });

export type ElastiCacheCacheParameterGroupInstance = InstanceType<
  typeof ElastiCacheCacheParameterGroup
>;

type LiveGroup =
  DescribeCacheParameterGroupsOutput["CacheParameterGroups"][number];

/** The most parameters that one call takes. */
const PARAMETERS_PER_CALL = 20;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function readGroup(CacheParameterGroupName: string): Promise<LiveGroup> {
  const elastiCache = elastiCacheClient();
  let found: LiveGroup | undefined;
  try {
    found = await findEntry(
      async (Marker) => {
        const page = await elastiCache.describeCacheParameterGroups({
          CacheParameterGroupName,
          Marker,
        });
        return { entries: page.CacheParameterGroups, next: page.Marker };
      },
      (entry) => [entry.CacheParameterGroupName],
      [CacheParameterGroupName],
    );
  } catch (error) {
    const known = matchError(error, elastiCache.describeCacheParameterGroups);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
  }
  if (!found) {
    throw new ResourceNotFoundError(
      "ElastiCacheCacheParameterGroup was not found",
    );
  }
  return found;
}

/** The parameters that someone has set, without the defaults. */
async function readParameters(
  CacheParameterGroupName: string,
): Promise<Record<string, string>> {
  const elastiCache = elastiCacheClient();
  const found: Record<string, string> = {};
  const markers = new Set<string>();
  let Marker: string | undefined;
  try {
    do {
      const page = await elastiCache.describeCacheParameters({
        CacheParameterGroupName,
        Source: "user",
        Marker,
      });
      // The client's type leaves out the fields of a parameter.
      const parameters = page.Parameters as CacheParameterGroup["Parameters"];
      for (const { ParameterName, ParameterValue } of parameters ?? []) {
        if (ParameterName) found[ParameterName] = ParameterValue ?? "";
      }
      Marker = page.Marker || undefined;
      if (Marker && markers.has(Marker)) {
        throw new Error("The list of parameters returned the same page again");
      }
      if (Marker) markers.add(Marker);
    } while (Marker);
  } catch (error) {
    const known = matchError(error, elastiCache.describeCacheParameters);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "ElastiCacheCacheParameterGroup was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
  return found;
}

function* chunks<T>(entries: T[]): Generator<T[]> {
  for (let i = 0; i < entries.length; i += PARAMETERS_PER_CALL) {
    yield entries.slice(i, i + PARAMETERS_PER_CALL);
  }
}

async function setParameters(
  CacheParameterGroupName: string,
  parameters: Record<string, string>,
): Promise<void> {
  for (const chunk of chunks(Object.entries(parameters))) {
    await elastiCacheClient().modifyCacheParameterGroup({
      CacheParameterGroupName,
      ParameterNameValues: chunk.map(([ParameterName, ParameterValue]) => ({
        ParameterName,
        ParameterValue,
      })),
    });
  }
}

async function resetParameters(
  CacheParameterGroupName: string,
  names: string[],
): Promise<void> {
  for (const chunk of chunks(names)) {
    await elastiCacheClient().resetCacheParameterGroup({
      CacheParameterGroupName,
      ParameterNameValues: chunk.map((ParameterName) => ({ ParameterName })),
    });
  }
}

/**
 * Deletes the group that this create made, and returns the error to throw. The
 * next deploy couldn't tell who made the group.
 */
async function undoCreate(
  CacheParameterGroupName: string,
  error: unknown,
): Promise<Error> {
  // Without metadata, the error isn't an answer of AWS. The run may have lost
  // its hold, so it must not change anything else.
  if (errorMetadata(error)) {
    try {
      await elastiCacheClient().deleteCacheParameterGroup({
        CacheParameterGroupName,
      });
      return new Error(
        `ElastiCache didn't accept the parameters of the new group ${CacheParameterGroupName}, so Notation deleted the group again: ${messageOf(error)}`,
        { cause: error },
      );
    } catch {
      // Reported below with the error that came first.
    }
  }
  return new ResourceCreationUnknownError(
    `The cache parameter group ${CacheParameterGroupName} was created, but its parameters were not set: ${messageOf(error)} The next deploy can't confirm that it owns the group. Delete the group before you deploy again.`,
    { cause: error },
  );
}
