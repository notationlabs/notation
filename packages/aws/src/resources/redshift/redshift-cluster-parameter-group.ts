// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type { DescribeClusterParametersOutput } from "@notation/blueprints-aws-redshift";
import { sortedJson } from "@notation/utils";
import { tagsValue } from "src/resources/tags";
import { createGroup, groupExists } from "src/resources/utils/database/group";
import { databaseName } from "src/resources/utils/database/names";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { resourceArn } from "src/resources/utils/resource-arn";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { redshiftClient } from "./client";
import { waiting } from "src/resources/utils/wait";
import {
  codeOf,
  find,
  knownError,
  messageOf,
  standard,
  writeTags,
  type Context,
} from "./shared";

const KIND = "cluster parameter group";

/** The most parameters that Redshift takes in one request. */
const BATCH = 20;

const sameName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

const parametersValue = v.pipe(
  v.array(
    v.strictObject({
      ParameterName: v.pipe(v.string(), v.minLength(1)),
      ParameterValue: v.pipe(
        v.string(),
        v.minLength(
          1,
          "Expected a value. Leave the parameter out to give it the default of Redshift",
        ),
      ),
      ApplyType: v.optional(v.picklist(["static", "dynamic"])),
    }),
  ),
  v.check(
    (parameters) =>
      new Set(parameters.map((entry) => entry.ParameterName.toLowerCase()))
        .size === parameters.length,
    "Expected each parameter once",
  ),
);

export type RedshiftParameter = v.InferOutput<typeof parametersValue>[number];

export type RedshiftClusterParameterGroupKey = { ParameterGroupName: string };

export type RedshiftClusterParameterGroupUpdateParams = {
  Parameters?: RedshiftParameter[];
  Tags?: Tags;
};

export type RedshiftClusterParameterGroupCreateParams =
  RedshiftClusterParameterGroupKey &
    RedshiftClusterParameterGroupUpdateParams & {
      ParameterGroupFamily: string;
      Description: string;
    };

export type RedshiftClusterParameterGroupSchema = {
  Key: RedshiftClusterParameterGroupKey;
  CreateParams: RedshiftClusterParameterGroupCreateParams;
  UpdateParams: RedshiftClusterParameterGroupUpdateParams;
  ReadResult: {};
};

const fixed = (name: string) => () =>
  `Redshift can't change ${name} of a ${KIND}. Keep the value. To change it, declare a group with another ID and name, and use it in your clusters. Remove the old group in a later deploy.`;

const clusterParameterGroup = resource<RedshiftClusterParameterGroupSchema>({
  type: "aws/redshift/RedshiftClusterParameterGroup",
  provider: "@notation/aws/resources/redshift",
  deletes: false,
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. The settings of the databases of a
 * cluster. A change reaches every cluster that uses the group. Deploy never
 * reboots a cluster, so a static parameter waits until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over.
 * Redshift refuses to delete a group that a cluster uses.
 *
 * Follows the blueprint `aws/redshift/cluster-parameter-group` at version 1.0.0.
 */
export const RedshiftClusterParameterGroup = clusterParameterGroup
  .defineSchema({
    /** The name, in lowercase. */
    ParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: databaseName(255),
      rejectReplace: fixed("ParameterGroupName"),
    },
    /** The version of the engine, such as `redshift-2.0`. */
    ParameterGroupFamily: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("ParameterGroupFamily"),
    },
    Description: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("Description"),
    },
    /**
     * The settings that differ from the defaults of Redshift. Deploy resets
     * every other parameter that someone has set in the group. The values are
     * visible in the state and in plans, so they must not hold a secret.
     *
     * `ApplyType` is only for `wlm_json_configuration`.
     */
    Parameters: {
      propertyType: "param",
      presence: "optional",
      default: [],
      value: parametersValue,
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { ParameterGroupName } = params;
      await createGroup(ParameterGroupName, context, {
        create: async () => {
          if (await findGroup(ParameterGroupName)) {
            throw groupExists(KIND, ParameterGroupName);
          }
          try {
            await redshiftClient().createClusterParameterGroup({
              ParameterGroupName,
              ParameterGroupFamily: params.ParameterGroupFamily,
              Description: params.Description,
              Tags: tagList(params.Tags, "Key", "Value"),
            });
          } catch (error) {
            const known = knownError(error);
            if (known?.kind === "already exists") {
              throw groupExists(KIND, ParameterGroupName, error);
            }
            throw mapToStandardCreateError(error, { known });
          }
        },
        configure: async (created) => {
          const wanted = params.Parameters ?? [];
          if (wanted.length > 0) {
            await configure(ParameterGroupName, wanted, [], created);
          }
        },
        remove: () => deleteGroup(ParameterGroupName),
      });
    },

    // The family and the description are left out, because a difference in them
    // would ask for another group.
    read: async ({ ParameterGroupName }, _context, params) => {
      const group = await findGroup(ParameterGroupName);
      if (!group) throw notFound();
      return {
        ParameterGroupName,
        Parameters: observed(
          await liveParameters(ParameterGroupName),
          params?.Parameters ?? [],
        ),
        Tags: tagsOfList(group.Tags, "Key", "Value"),
      };
    },

    update: async ({ ParameterGroupName }, patch, params, state, context) => {
      if ("Parameters" in patch) {
        await configure(
          ParameterGroupName,
          params.Parameters ?? [],
          state?.Parameters ?? [],
          context,
        );
      }
      if ("Tags" in patch) {
        const group = await findGroup(ParameterGroupName);
        if (!group) throw notFound();
        await writeTags(
          await resourceArn(
            "arn:{partition}:redshift:{region}:{account}:parametergroup:{ParameterGroupName}",
            { ParameterGroupName },
          ),
          tagsOfList(group.Tags, "Key", "Value"),
          params.Tags,
        );
      }
    },

    delete: ({ ParameterGroupName }) => deleteGroup(ParameterGroupName),
  });

export type RedshiftClusterParameterGroupInstance = InstanceType<
  typeof RedshiftClusterParameterGroup
>;

const notFound = () =>
  new ResourceNotFoundError("RedshiftClusterParameterGroup was not found");

type LiveParameter = NonNullable<
  DescribeClusterParametersOutput["Parameters"]
>[number];

async function findGroup(ParameterGroupName: string) {
  const output = await find(() =>
    redshiftClient().describeClusterParameterGroups({ ParameterGroupName }),
  );
  return output?.ParameterGroups?.find(
    (group) => group.ParameterGroupName === ParameterGroupName,
  );
}

async function deleteGroup(ParameterGroupName: string): Promise<void> {
  try {
    await redshiftClient().deleteClusterParameterGroup({ ParameterGroupName });
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return;
    if (known?.kind === "refused") {
      throw new ResourceDeletionRefusedError(
        `Redshift refused to delete the ${KIND} ${ParameterGroupName}: ${messageOf(error)} It only deletes a group that no cluster uses. Move each cluster to another group first.`,
        { cause: error },
      );
    }
    throw standard(error);
  }
}

/** Reads every page. */
async function liveParameters(
  ParameterGroupName: string,
): Promise<LiveParameter[]> {
  const parameters: LiveParameter[] = [];
  const markers = new Set<string>();
  let Marker: string | undefined;
  do {
    const page = await find(() =>
      redshiftClient().describeClusterParameters({
        ParameterGroupName,
        Marker,
      }),
    );
    if (!page) throw notFound();
    parameters.push(...(page.Parameters ?? []));
    Marker = page.Marker || undefined;
    if (Marker && markers.has(Marker)) {
      throw new Error("Redshift returned the same page of parameters again");
    }
    if (Marker) markers.add(Marker);
  } while (Marker);
  return parameters;
}

/** `wlm_json_configuration` is JSON, which Redshift can write in another form. */
function sameText(live: string | undefined, wanted: string): boolean {
  if (live === wanted) return true;
  const [a, b] = [live, wanted].map(json);
  return a !== undefined && a === b;
}

function json(text: string | undefined): string | undefined {
  if (!text || !/^\s*[[{]/.test(text)) return undefined;
  try {
    return sortedJson.encode(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * Returns the parameters to compare with the config: each of `wanted` with its
 * live value, and then each other parameter that someone has set. An entry
 * whose value is live is returned as the config has it.
 */
function observed(
  live: LiveParameter[],
  wanted: RedshiftParameter[],
): RedshiftParameter[] {
  const known = wanted.flatMap((entry) => {
    const value = live.find(({ ParameterName }) =>
      sameName(ParameterName, entry.ParameterName),
    )?.ParameterValue;
    if (sameText(value, entry.ParameterValue)) return [entry];
    return value ? [{ ...entry, ParameterValue: value }] : [];
  });
  const others = live
    .filter(
      ({ Source, ParameterName = "" }) =>
        Source === "user" &&
        !wanted.some((entry) => sameName(ParameterName, entry.ParameterName)),
    )
    .map(({ ParameterName = "", ParameterValue = "" }) => ({
      ParameterName,
      ParameterValue,
    }))
    .sort((a, b) => (a.ParameterName < b.ParameterName ? -1 : 1));
  return [...known, ...others];
}

/**
 * Makes the parameters of a group equal to `wanted`, with only the calls that
 * it needs. `previous` has the parameters that deploy set last.
 */
async function configure(
  ParameterGroupName: string,
  wanted: RedshiftParameter[],
  previous: RedshiftParameter[],
  context: Context,
): Promise<void> {
  const current = observed(await liveParameters(ParameterGroupName), wanted);
  const removed = current.filter(
    ({ ParameterName }) =>
      !wanted.some((entry) => sameName(ParameterName, entry.ParameterName)),
  );
  const changed = wanted.filter((entry) => {
    const last = previous.find(({ ParameterName }) =>
      sameName(ParameterName, entry.ParameterName),
    );
    return (
      !current.some((other) => sameValue(other, entry)) ||
      (last !== undefined && last.ApplyType !== entry.ApplyType)
    );
  });
  const redshift = redshiftClient();
  try {
    for (const batch of batches(removed)) {
      await redshift.resetClusterParameterGroup({
        ParameterGroupName,
        // Redshift resets every parameter unless this is false.
        ResetAllParameters: false,
        Parameters: batch.map(({ ParameterName }) => ({ ParameterName })),
      });
    }
    for (const Parameters of batches(changed)) {
      await redshift.modifyClusterParameterGroup({
        ParameterGroupName,
        Parameters,
      });
    }
  } catch (error) {
    // Redshift is still busy with an earlier change. The next attempt reads the
    // group, and makes only the changes that are left.
    if (codeOf(error) === "InvalidClusterParameterGroupState") {
      throw waiting(
        `Redshift to finish the last change of ${ParameterGroupName}`,
        context,
      );
    }
    throw standard(error);
  }
}

function batches<T>(entries: T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < entries.length; start += BATCH) {
    result.push(entries.slice(start, start + BATCH));
  }
  return result;
}
