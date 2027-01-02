import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeDBParametersOutput } from "@notation/blueprints-aws-rds";
import * as v from "valibot";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { knownError } from "./errors";
import { createGroup, groupExists } from "./group";
import { rdsName } from "./names";
import { readTags, writeTags } from "./tags";

// What RDSDBParameterGroup and RDSDBClusterParameterGroup share. RDS has the
// same calls for both, under other names.

export type GroupParameter = {
  ParameterName: string;
  ParameterValue: string;
  ApplyMethod?: "immediate" | "pending-reboot";
};

/** The most parameters that RDS takes in one request. */
const BATCH = 20;

/** How often deploy waits for an earlier change, for about four minutes. */
const MAX_WAITS = 8;

type LiveParameter = DescribeDBParametersOutput["Parameters"][number];

type ParameterRequest = {
  ParameterName: string;
  ParameterValue?: string;
  ApplyMethod: "immediate" | "pending-reboot";
};

const sameName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

export const groupName = rdsName(255);

export const parametersValue = v.pipe(
  v.array(
    v.strictObject({
      ParameterName: v.pipe(v.string(), v.minLength(1)),
      ParameterValue: v.pipe(
        v.string(),
        v.minLength(
          1,
          "Expected a value. Leave the parameter out to give it the default of the engine",
        ),
      ),
      ApplyMethod: v.optional(v.picklist(["immediate", "pending-reboot"])),
    }),
  ),
  v.check(
    (parameters) =>
      new Set(parameters.map((entry) => entry.ParameterName.toLowerCase()))
        .size === parameters.length,
    "Expected each parameter once",
  ),
);

/** The calls for one of the two kinds of group. */
export type ParameterGroupApi = {
  /** The kind, such as `DB parameter group`. */
  kind: string;
  /** What uses such a group, such as `DB instance`. */
  user: string;
  find: (name: string) => Promise<{ ARN: string } | undefined>;
  parameters: (
    name: string,
    Marker: string | undefined,
  ) => Promise<{ Parameters?: LiveParameter[]; Marker?: string }>;
  modify: (name: string, parameters: ParameterRequest[]) => Promise<unknown>;
  reset: (name: string, parameters: ParameterRequest[]) => Promise<unknown>;
  delete: (name: string) => Promise<unknown>;
};

async function findGroup(
  api: ParameterGroupApi,
  name: string,
): Promise<{ ARN: string } | undefined> {
  try {
    return await api.find(name);
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

export async function createParameterGroup(
  api: ParameterGroupApi,
  name: string,
  create: () => Promise<unknown>,
  parameters: GroupParameter[],
  context: ResourceOperationContext | undefined,
): Promise<void> {
  await createGroup(name, context, {
    create: async () => {
      if (await findGroup(api, name)) throw groupExists(api.kind, name);
      try {
        await create();
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "already exists") {
          throw groupExists(api.kind, name, error);
        }
        throw mapToStandardCreateError(error, { known });
      }
    },
    configure: async (context) => {
      if (parameters.length > 0) {
        await configure(api, name, parameters, [], context);
      }
    },
    remove: () => deleteParameterGroup(api, name),
  });
}

export async function readParameterGroup(
  api: ParameterGroupApi,
  name: string,
  wanted: unknown,
): Promise<{ ARN: string; Parameters: GroupParameter[]; Tags: Tags }> {
  const group = await findGroup(api, name);
  if (!group) throw new ResourceNotFoundError(`The ${api.kind} was not found`);
  const [live, tags] = await Promise.all([
    liveParameters(api, name),
    readTags(tagTarget(group.ARN, "ARN")),
  ]);
  return {
    ARN: group.ARN,
    Parameters: readParameters(live, Array.isArray(wanted) ? wanted : []),
    Tags: tags,
  };
}

export async function updateParameterGroup(
  api: ParameterGroupApi,
  name: string,
  patch: { Parameters?: unknown; Tags?: unknown },
  params: { Parameters?: GroupParameter[]; Tags?: Tags },
  state: { Parameters?: GroupParameter[] },
  context: ResourceOperationContext | undefined,
): Promise<void> {
  await keepContext(context, async () => {
    if ("Parameters" in patch) {
      const previous = state.Parameters ?? [];
      await configure(api, name, params.Parameters ?? [], previous, context);
    }
    if ("Tags" in patch) {
      const group = await findGroup(api, name);
      await writeTags(tagTarget(group?.ARN, "ARN"), params.Tags ?? {});
    }
  });
}

export async function deleteParameterGroup(
  api: ParameterGroupApi,
  name: string,
): Promise<void> {
  try {
    await api.delete(name);
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return;
    if (known?.kind === "refused") {
      throw new ResourceDeletionRefusedError(
        `${(error as Error).message} RDS only deletes a ${api.kind} that no ${api.user} uses. A stopped one counts too. Move each ${api.user} to another group first.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}

async function liveParameters(
  api: ParameterGroupApi,
  name: string,
): Promise<LiveParameter[]> {
  try {
    return await allParameters((Marker) => api.parameters(name, Marker));
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(`The ${api.kind} was not found`, {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

async function configure(
  api: ParameterGroupApi,
  name: string,
  wanted: GroupParameter[],
  previous: GroupParameter[],
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const live = await liveParameters(api, name);
  try {
    await writeParameters(live, wanted, previous, {
      modify: (parameters) => api.modify(name, parameters),
      reset: (parameters) => api.reset(name, parameters),
    });
  } catch (error) {
    // For some seconds after a static parameter was changed, RDS refuses to
    // reset it.
    const waits = typeof context?.waits === "number" ? context.waits : 0;
    if (/pending changes/.test((error as Error).message) && waits < MAX_WAITS) {
      throw waiting(`RDS to finish the last change of ${name}`, context);
    }
    throw mapToStandardError(error, { known: knownError(error) });
  }
}

/** Reads every page, because a value can be set without the source `user`. */
async function allParameters(
  page: (Marker: string | undefined) => Promise<{
    Parameters?: LiveParameter[];
    Marker?: string;
  }>,
): Promise<LiveParameter[]> {
  const parameters: LiveParameter[] = [];
  const markers = new Set<string>();
  let marker: string | undefined;
  do {
    const result = await page(marker);
    parameters.push(...(result.Parameters ?? []));
    marker = result.Marker || undefined;
    if (marker && markers.has(marker)) {
      throw new Error("RDS returned the same page of parameters again");
    }
    if (marker) markers.add(marker);
  } while (marker);
  return parameters;
}

/**
 * Returns the parameters to compare with the config: each of `wanted` with its
 * live value, and then each other parameter that someone has set. An entry
 * whose value is live is returned as the config has it, because RDS doesn't
 * return the order or how a value was applied.
 */
function readParameters(
  live: LiveParameter[],
  wanted: GroupParameter[],
): GroupParameter[] {
  const known = wanted.flatMap((entry) => {
    const found = live.find(({ ParameterName }) =>
      sameName(ParameterName, entry.ParameterName),
    );
    if (found?.ParameterValue === entry.ParameterValue) return [entry];
    return found?.ParameterValue
      ? [{ ...entry, ParameterValue: found.ParameterValue }]
      : [];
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
 *
 * A parameter that isn't wanted is reset. To write its default instead would
 * keep it set, and on Aurora it would then still override the cluster's group.
 */
async function writeParameters(
  live: LiveParameter[],
  wanted: GroupParameter[],
  previous: GroupParameter[],
  calls: {
    modify: (parameters: ParameterRequest[]) => Promise<unknown>;
    reset: (parameters: ParameterRequest[]) => Promise<unknown>;
  },
): Promise<void> {
  const current = readParameters(live, wanted);
  /** The name as RDS has it, and how to apply a change of the parameter. */
  const described = (name: string): ParameterRequest => {
    const found = live.find(({ ParameterName }) =>
      sameName(ParameterName, name),
    );
    return {
      ParameterName: found?.ParameterName ?? name,
      ApplyMethod:
        found?.ApplyType === "dynamic" ? "immediate" : "pending-reboot",
    };
  };

  const removed = current
    .filter(
      ({ ParameterName }) =>
        !wanted.some((entry) => sameName(ParameterName, entry.ParameterName)),
    )
    .map(({ ParameterName }) => described(ParameterName));
  const changed = wanted
    .filter((entry) => {
      const last = previous.find(({ ParameterName }) =>
        sameName(ParameterName, entry.ParameterName),
      );
      return (
        !current.some((other) => sameValue(other, entry)) ||
        (last !== undefined && last.ApplyMethod !== entry.ApplyMethod)
      );
    })
    .map(({ ParameterName, ParameterValue, ApplyMethod }) => ({
      ...described(ParameterName),
      ParameterValue,
      ...(ApplyMethod && { ApplyMethod }),
    }));

  for (const batch of batches(removed)) await calls.reset(batch);
  for (const batch of batches(changed)) await calls.modify(batch);
}

function batches<T>(entries: T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < entries.length; start += BATCH) {
    result.push(entries.slice(start, start + BATCH));
  }
  return result;
}
