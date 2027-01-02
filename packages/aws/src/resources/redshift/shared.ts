import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { replaceTags, tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { redshiftClient } from "./client";

// What the hand-written resources of Redshift share.

export type Context = ResourceOperationContext | undefined;

type Kind = "not found" | "already exists" | "refused" | "retry";

// The blueprints have most codes as the API sends them, such as
// `ClusterNotFound`. The client compares them with the names of the SDK, which
// end in `Fault`, so it doesn't recognise those errors.
const KINDS: Record<string, Kind> = {
  ClusterNotFound: "not found",
  ClusterParameterGroupAlreadyExists: "already exists",
  ClusterParameterGroupNotFound: "not found",
  ClusterSnapshotAlreadyExists: "already exists",
  ClusterSnapshotNotFound: "not found",
  DependentServiceRequestThrottling: "retry",
  InvalidClusterParameterGroupState: "refused",
  InvalidClusterSnapshotState: "refused",
  InvalidClusterState: "refused",
  SnapshotCopyAlreadyDisabled: "not found",
  SnapshotCopyAlreadyEnabled: "already exists",
};

/** The code of an error of Redshift, without the ending `Fault`. */
export const codeOf = (error: unknown) =>
  errorMetadata(error)?.code?.replace(/Fault$/, "") ?? "";

/** Returns what a failed call means, by the code of the error if it is listed. */
export function knownError(error: unknown) {
  const kind = KINDS[codeOf(error)];
  return kind ? { kind } : matchError(error);
}

export const isMissing = (error: unknown) =>
  knownError(error)?.kind === "not found";

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const standard = (error: unknown) =>
  mapToStandardError(error, { known: knownError(error) });

/** Makes a read. Returns undefined if Redshift can't find what it asks for. */
export async function find<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw standard(error);
  }
}

/**
 * Returns the error to throw for a failed change of a cluster or of a setting
 * of it. Redshift refuses the change while the cluster isn't available, so
 * deploy makes it again. The error has no context of its own, because the call
 * changed nothing.
 */
export function clusterError(
  cluster: string,
  error: unknown,
  map: (error: unknown) => unknown = standard,
): unknown {
  if (codeOf(error) !== "InvalidClusterState") return map(error);
  return new ResourceOperationPendingError(
    `Waiting for the cluster ${cluster} to be available: ${messageOf(error)}`,
    { retryAfterMs: 20_000, cause: error },
  );
}

/** How often a create sends a call again after a lost answer. */
const RESENDS = 5;

/**
 * Turns on a setting of a cluster. Every cluster has the setting, so create
 * reads it first and refuses one that is on already, because someone else may
 * have set it. The call can be made again, so a lost answer doesn't fail the
 * create: the next attempt gets `free` in its context, which says that the
 * setting was off before the first call.
 */
export const turnOn = (setting: Setting): Promise<void> =>
  keepContext(setting.context, () => attemptTurnOn(setting));

type Setting = {
  cluster: string;
  context: Context;
  isOn: () => Promise<boolean>;
  /** The error for a setting that is on already. */
  taken: string;
  send: () => Promise<unknown>;
};

async function attemptTurnOn(options: Setting): Promise<void> {
  const { cluster, context } = options;
  // A plain error, because deploy takes over a resource that is reported as
  // existing.
  if (!context?.free && (await options.isOn())) throw new Error(options.taken);
  try {
    await options.send();
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "already exists") {
      // An earlier attempt turned it on, and its answer was lost.
      if (context?.free && (await options.isOn())) return;
      throw new Error(options.taken, { cause: error });
    }
    if (
      awsCallMayHaveTakenEffect(error) &&
      Number(context?.waits ?? 0) < RESENDS
    ) {
      throw waiting(`Redshift to answer for the cluster ${cluster}`, context, {
        free: true,
      });
    }
    throw clusterError(cluster, error, () =>
      mapToStandardCreateError(error, { known }),
    );
  }
}

/** Returns a cluster, or throws the error for a missing resource. */
export async function readCluster(name: string, ClusterIdentifier: string) {
  const output = await find(() =>
    redshiftClient().describeClusters({ ClusterIdentifier }),
  );
  const cluster = output?.Clusters?.find(
    (entry) => entry.ClusterIdentifier === ClusterIdentifier,
  );
  if (!cluster) throw new ResourceNotFoundError(`${name} was not found`);
  return cluster;
}

/** Makes the tags of the resource with this ARN equal to `wanted`. */
export async function writeTags(
  ResourceName: string,
  live: Tags,
  wanted: Tags = {},
): Promise<void> {
  const redshift = redshiftClient();
  try {
    await replaceTags(live, wanted, {
      untag: (TagKeys) => redshift.deleteTags({ ResourceName, TagKeys }),
      tag: (tags) =>
        redshift.createTags({
          ResourceName,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw standard(error);
  }
}
