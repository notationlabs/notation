import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import * as v from "valibot";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { knownError } from "./errors";
import { createGroup, groupExists } from "./group";
import { databaseName } from "./names";
import type { TagCalls } from "./tags";

// What the parameter groups of RDS, Neptune and DocumentDB share. The services
// have the same calls, and those for a cluster have other names.

export type GroupParameter = {
  ParameterName: string;
  ParameterValue: string;
  ApplyMethod?: "immediate" | "pending-reboot";
};

/** The most parameters that AWS takes in one request. */
const BATCH = 20;

/** How often deploy waits for an earlier change, for about four minutes. */
const MAX_WAITS = 8;

type LiveParameter = {
  ParameterName?: string;
  ParameterValue?: string;
  Source?: string;
  ApplyType?: string;
};

/**
 * The sources of a value that someone has set. RDS returns `user`, and the docs
 * of the services also name `customer`.
 */
const SET = ["user", "customer"];

type ParameterRequest = {
  ParameterName: string;
  ApplyMethod: "immediate" | "pending-reboot";
};

type ParameterValue = ParameterRequest & { ParameterValue: string };

const sameName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

export const groupName = databaseName(255);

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

/** The message for a param that only a new group can have. */
export const fixedGroup = (kind: string, name: string) => () =>
  `AWS can't change ${name} of a ${kind}, and deploy doesn't replace an untested resource. Keep the value. To change it, declare a group with another ID and name, and use it in your databases. Remove the old group in a later deploy.`;

/** The calls for one of the two kinds of group. */
export type ParameterGroupApi = {
  /** The kind, such as `DB parameter group`. */
  kind: string;
  /** What uses such a group, such as `DB instance`. */
  user: string;
  tags: TagCalls;
  find: (name: string) => Promise<{ ARN: string } | undefined>;
  parameters: (
    name: string,
    Marker: string | undefined,
  ) => Promise<{ Parameters?: LiveParameter[]; Marker?: string }>;
  modify: (name: string, parameters: ParameterValue[]) => Promise<unknown>;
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
    api.tags.read(tagTarget(group.ARN, "ARN")),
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
      await api.tags.write(tagTarget(group?.ARN, "ARN"), params.Tags ?? {});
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
        `${(error as Error).message} AWS only deletes a ${api.kind} that no ${api.user} uses. A stopped one counts too. Move each ${api.user} to another group first.`,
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
    // For some seconds after a static parameter was changed, AWS refuses to
    // reset it.
    const waits = typeof context?.waits === "number" ? context.waits : 0;
    if (/pending changes/.test((error as Error).message) && waits < MAX_WAITS) {
      throw waiting(`AWS to finish the last change of ${name}`, context);
    }
    throw mapToStandardError(error, { known: knownError(error) });
  }
}

/** Reads every page, because a value can be set without a source in `SET`. */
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
      throw new Error("AWS returned the same page of parameters again");
    }
    if (marker) markers.add(marker);
  } while (marker);
  return parameters;
}

/**
 * Returns the parameters to compare with the config: each of `wanted` with its
 * live value, and then each other parameter that someone has set. An entry
 * whose value is live is returned as the config has it, because AWS doesn't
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
        SET.includes(Source ?? "") &&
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
    modify: (parameters: ParameterValue[]) => Promise<unknown>;
    reset: (parameters: ParameterRequest[]) => Promise<unknown>;
  },
): Promise<void> {
  const current = readParameters(live, wanted);
  /** The name as AWS has it, and how to apply a change of the parameter. */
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
