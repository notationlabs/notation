// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { DescribeParameterGroupsOutput } from "@notation/blueprints-aws-memorydb";
import type { ParameterGroup } from "@notation/blueprints-aws-memorydb/parameter-group";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { memoryDBClient } from "./client";

export type MemoryDBParameterGroupUpdateParams = {
  Parameters?: Record<string, string>;
  Tags?: Tags;
};

export type MemoryDBParameterGroupSchema = {
  Key: { ParameterGroupName: string };
  CreateParams: {
    ParameterGroupName: string;
    Family: string;
    Description?: string;
  } & MemoryDBParameterGroupUpdateParams;
  UpdateParams: MemoryDBParameterGroupUpdateParams;
  ReadResult: { ARN: string };
};

const memoryDBParameterGroup = resource<MemoryDBParameterGroupSchema>({
  type: "aws/memorydb/MemoryDBParameterGroup",
  provider: "@notation/aws/resources/memorydb",
  deletes: false,
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. A group of engine parameters for MemoryDB
 * clusters. A change applies to the clusters that use the group at once. Create
 * fails when a group has the name, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/memorydb/parameter-group` at version 1.0.0.
 */
export const MemoryDBParameterGroup = memoryDBParameterGroup
  .defineSchema({
    ParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(255),
        v.regex(
          /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
          "Expected lowercase letters, digits and single hyphens, starting with a letter",
        ),
      ),
    },
    /** The engine and its major version, such as `memorydb_valkey7`. */
    Family: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.string(),
    },
    /**
     * The parameters to set. Deploy resets one that you remove, and doesn't see
     * others that someone set, because MemoryDB doesn't tell them from defaults.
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
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { ParameterGroupName } = params;
      const memoryDB = memoryDBClient();
      // The context says that an earlier attempt of this create made the group.
      if (!context?.created) {
        if (await findGroup(ParameterGroupName)) {
          throw new Error(
            `Refusing to take over an existing MemoryDB parameter group named ${ParameterGroupName}. Choose another name, or delete the group if it is yours and no cluster uses it.`,
          );
        }
        try {
          await memoryDB.createParameterGroup({
            ParameterGroupName,
            Family: params.Family,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          const known = matchError(error, memoryDB.createParameterGroup);
          // Deploy takes over a resource that is reported as existing.
          if (known?.kind === "already exists") throw error;
          throw mapToStandardCreateError(error, { known });
        }
      }
      try {
        await setParameters(ParameterGroupName, params.Parameters ?? {});
      } catch (error) {
        if (
          matchError(error)?.kind === "retry" ||
          awsCallMayHaveTakenEffect(error)
        ) {
          throw waiting(
            `MemoryDB to set the parameters of the new group ${ParameterGroupName}`,
            context,
            { created: true },
          );
        }
        throw await undoCreate(ParameterGroupName, error);
      }
    },

    // The family and the description can't change, so they are left out.
    read: async ({ ParameterGroupName }, _context, params) => {
      const live = await findGroup(ParameterGroupName);
      if (!live) {
        throw new ResourceNotFoundError("MemoryDBParameterGroup was not found");
      }
      return {
        ParameterGroupName,
        ARN: live.ARN,
        Parameters: await readParameters(
          ParameterGroupName,
          Object.keys(params?.Parameters ?? {}),
        ),
        Tags: await readTags(tagTarget(live.ARN, "ARN")),
      };
    },

    update: async ({ ParameterGroupName }, patch, params, state) => {
      if ("Parameters" in patch) {
        const wanted = params.Parameters ?? {};
        const current = await readParameters(
          ParameterGroupName,
          Object.keys(wanted),
        );
        try {
          await resetParameters(
            ParameterGroupName,
            Object.keys(state.Parameters ?? {}).filter(
              (name) => !Object.hasOwn(wanted, name),
            ),
          );
          await setParameters(
            ParameterGroupName,
            Object.fromEntries(
              Object.entries(wanted).filter(
                ([name, value]) => current[name] !== value,
              ),
            ),
          );
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if (!("Tags" in patch)) return;
      const live = await findGroup(ParameterGroupName);
      const ResourceArn = tagTarget(live?.ARN, "ARN");
      const memoryDB = memoryDBClient();
      const current = await readTags(ResourceArn);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (TagKeys) => memoryDB.untagResource({ ResourceArn, TagKeys }),
          tag: (tags) =>
            memoryDB.tagResource({
              ResourceArn,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async ({ ParameterGroupName }) => {
      const memoryDB = memoryDBClient();
      try {
        await memoryDB.deleteParameterGroup({ ParameterGroupName });
      } catch (error) {
        const known = matchError(error, memoryDB.deleteParameterGroup);
        if (known?.code === MISSING) return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `MemoryDB refused to delete the parameter group ${ParameterGroupName}: ${messageOf(error)} Give the clusters that use it another group, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },
  });

export type MemoryDBParameterGroupInstance = InstanceType<
  typeof MemoryDBParameterGroup
>;

type LiveGroup = DescribeParameterGroupsOutput["ParameterGroups"][number];

/**
 * The error for a missing group. A missing service-linked role is "not found"
 * too, and says nothing about the group.
 */
const MISSING = "ParameterGroupNotFoundFault";

/** The most parameters that one call takes. */
const PARAMETERS_PER_CALL = 20;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Returns undefined if the group doesn't exist. */
async function findGroup(
  ParameterGroupName: string,
): Promise<LiveGroup | undefined> {
  const memoryDB = memoryDBClient();
  try {
    return await findEntry(
      async (NextToken) => {
        const page = await memoryDB.describeParameterGroups({
          ParameterGroupName,
          NextToken,
        });
        return { entries: page.ParameterGroups, next: page.NextToken };
      },
      (entry) => [entry.Name],
      [ParameterGroupName],
    );
  } catch (error) {
    const known = matchError(error, memoryDB.describeParameterGroups);
    if (known?.code === MISSING) return undefined;
    throw mapToStandardError(error, { known });
  }
}

/** Returns the values of the parameters in `names` that the group has. */
async function readParameters(
  ParameterGroupName: string,
  names: string[],
): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  if (names.length === 0) return found;
  const memoryDB = memoryDBClient();
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    let page;
    try {
      page = await memoryDB.describeParameters({
        ParameterGroupName,
        NextToken,
      });
    } catch (error) {
      const known = matchError(error, memoryDB.describeParameters);
      if (known?.code === MISSING) {
        throw new ResourceNotFoundError(
          "MemoryDBParameterGroup was not found",
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
    // The client's type leaves out the fields of a parameter.
    const parameters = page.Parameters as ParameterGroup["Parameters"];
    for (const { Name, Value } of parameters ?? []) {
      if (Name && names.includes(Name)) found[Name] = Value ?? "";
    }
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list of parameters returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return found;
}

async function readTags(ResourceArn: string): Promise<Tags> {
  const memoryDB = memoryDBClient();
  try {
    const { TagList } = await memoryDB.listTags({ ResourceArn });
    return tagsOfList(TagList, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, memoryDB.listTags),
    });
  }
}

function* chunks<T>(entries: T[]): Generator<T[]> {
  for (let i = 0; i < entries.length; i += PARAMETERS_PER_CALL) {
    yield entries.slice(i, i + PARAMETERS_PER_CALL);
  }
}

async function setParameters(
  ParameterGroupName: string,
  parameters: Record<string, string>,
): Promise<void> {
  for (const chunk of chunks(Object.entries(parameters))) {
    await memoryDBClient().updateParameterGroup({
      ParameterGroupName,
      ParameterNameValues: chunk.map(([ParameterName, ParameterValue]) => ({
        ParameterName,
        ParameterValue,
      })),
    });
  }
}

async function resetParameters(
  ParameterGroupName: string,
  names: string[],
): Promise<void> {
  for (const ParameterNames of chunks(names)) {
    await memoryDBClient().resetParameterGroup({
      ParameterGroupName,
      ParameterNames,
    });
  }
}

/**
 * Deletes the group that this create made, and returns the error to throw. The
 * next deploy couldn't tell who made the group.
 */
async function undoCreate(
  ParameterGroupName: string,
  error: unknown,
): Promise<Error> {
  // Without metadata, the error isn't an answer of AWS. The run may have lost
  // its hold, so it must not change anything else.
  if (errorMetadata(error)) {
    try {
      await memoryDBClient().deleteParameterGroup({ ParameterGroupName });
      return new Error(
        `MemoryDB didn't accept the parameters of the new group ${ParameterGroupName}, so Notation deleted the group again: ${messageOf(error)}`,
        { cause: error },
      );
    } catch {
      // Reported below with the error that came first.
    }
  }
  return new ResourceCreationUnknownError(
    `The MemoryDB parameter group ${ParameterGroupName} was created, but its parameters were not set: ${messageOf(error)} The next deploy can't confirm that it owns the group. Delete the group before you deploy again.`,
    { cause: error },
  );
}
