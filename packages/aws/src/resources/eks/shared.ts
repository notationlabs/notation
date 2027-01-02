import * as v from "valibot";
import {
  ResourceDeletionRefusedError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { Cluster } from "@notation/blueprints-aws-eks/cluster";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagsOfMap,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { eksClient } from "./client";

export type Context = Parameters<typeof waiting>[1];
type Update = Cluster["update"];
export type Send = () => Promise<{ update: object }>;

/** What an update changes: a cluster, or something in it. */
type Target = {
  /** The name of the cluster. */
  name: string;
  nodegroupName?: string;
};

const nameOf = ({ name, nodegroupName }: Target) =>
  nodegroupName === undefined
    ? `the cluster ${name}`
    : `the node group ${nodegroupName} of the cluster ${name}`;

/** How often a resource can look unchanged after the call that deletes it. */
export const STALE_READS = 3;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const healthOf = (live: {
  health?: { issues?: { code?: string; message?: string }[] };
}) =>
  (live.health?.issues ?? [])
    .map(({ code, message }) => `${code}: ${message} `)
    .join("");

export const merged = <T extends object>(
  live?: T,
  wanted?: T,
): T | undefined =>
  live || wanted ? ({ ...live, ...wanted } as T) : undefined;

export const whole = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

export const kubernetesVersion = v.pipe(
  v.string(),
  v.regex(/^\d+\.\d+$/, 'Expected a version such as "1.33"'),
);

const minorOf = (version: string) => Number(version.split(".")[1]);

/** Compares two versions such as `1.9` and `1.33` by their numbers. */
export function compareVersions(a: string, b: string): number {
  const [major, otherMajor] = [a, b].map((text) => Number(text.split(".")[0]));
  return major - otherMajor || minorOf(a) - minorOf(b);
}

/** Returns the version of config if the live one is the same or newer. */
export const observedVersion = (
  wanted: string | undefined,
  live: string | undefined,
) =>
  wanted !== undefined &&
  live !== undefined &&
  compareVersions(live, wanted) >= 0
    ? wanted
    : live;

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  arn: string | undefined,
  live: Tags | undefined,
  wanted: Tags = {},
): Promise<void> {
  const resourceArn = tagTarget(arn, "ARN");
  const eks = eksClient();
  try {
    await replaceTags(tagsOfMap(live), wanted, {
      untag: (tagKeys) => eks.untagResource({ resourceArn, tagKeys }),
      tag: (tags) => eks.tagResource({ resourceArn, tags }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

export async function sendUpdate(
  target: Target,
  send: Send,
  context: Context,
): Promise<Update> {
  try {
    return (await send()).update as Update;
  } catch (error) {
    const known = matchError(error);
    // Another update runs, such as one that someone started in the console.
    if (known?.code === "ResourceInUseException") {
      throw waiting(
        `another update of ${nameOf(target)}: ${messageOf(error)}`,
        context,
        { updateId: undefined },
      );
    }
    throw mapToStandardError(error, { known });
  }
}

/** Waits for an update, and throws the errors of EKS if it failed. */
export async function checkUpdate(
  target: Target,
  updateId: string,
  context: Context,
): Promise<void> {
  const failure = await updateFailure(target, updateId);
  if (failure === undefined) return;
  if (failure === "running") {
    throw waiting(`EKS to update ${nameOf(target)}`, context);
  }
  throw new Error(`${failure} Fix the cause, then deploy again.`);
}

/** Returns why an update failed, `running`, or undefined if it succeeded. */
export async function updateFailure(
  target: Target,
  updateId: string,
): Promise<string | undefined> {
  const eks = eksClient();
  let update: Update;
  try {
    update = (await eks.describeUpdate({ ...target, updateId }))
      .update as Update;
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, eks.describeUpdate),
    });
  }
  if (update?.status === "Successful") return undefined;
  if (update?.status !== "Failed" && update?.status !== "Cancelled") {
    return "running";
  }
  const reasons = (update.errors ?? []).map(
    ({ errorCode, errorMessage }) => `${errorCode}: ${errorMessage}`,
  );
  if (update.cancellation?.reason) reasons.push(update.cancellation.reason);
  return `EKS reports ${update.status} for the update ${update.type ?? updateId} of ${nameOf(target)}. ${reasons.join(" ")}`;
}

/** How often deploy sends a delete again that EKS refuses as busy. */
const BUSY_RETRIES = 8;

/**
 * Deletes a part of a cluster, and waits until it is gone. Never sends an
 * accepted delete twice.
 */
export async function deletePart(
  part: string,
  context: Context,
  calls: {
    /** Returns undefined if the part doesn't exist. */
    read: () => Promise<{ status: string; health?: string } | undefined>;
    /** The states in which EKS doesn't accept a delete yet. */
    changing: readonly string[];
    /** Returns the ID of the update, if EKS makes one for the delete. */
    remove: () => Promise<string | undefined>;
    /** Throws if the update with the ID failed. */
    checkRemoval?: (updateId: string) => Promise<void>;
  },
): Promise<void> {
  await keepContext(context, async () => {
    const live = await calls.read();
    if (!live) return;
    const { status, health = "" } = live;
    const waits = Number(context?.waits ?? 0);
    if (status === "DELETING" || context?.deletedAt !== undefined) {
      if (typeof context?.removalId === "string") {
        await calls.checkRemoval?.(context.removalId);
      }
      const deletedAt = Number(context?.deletedAt ?? waits);
      if (status !== "DELETING" && waits - deletedAt > STALE_READS) {
        throw new Error(
          `EKS accepted the delete of ${part}, but it has the state ${status}. ${health}Check it in the EKS console before you try again.`,
        );
      }
      throw waiting(`EKS to delete ${part}`, context, { deletedAt });
    }
    if (calls.changing.includes(status)) {
      throw waiting(`${part}, which is ${status}`, context);
    }
    let removalId: string | undefined;
    try {
      removalId = await calls.remove();
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return;
      const refusals = Number(context?.refusals ?? 0);
      // EKS makes one update of a cluster at a time.
      if (known?.code === "ResourceInUseException" && refusals < BUSY_RETRIES) {
        throw waiting(
          `EKS to accept the delete of ${part}: ${messageOf(error)}`,
          context,
          { refusals: refusals + 1 },
        );
      }
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `EKS refused to delete ${part}: ${messageOf(error)}`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
    throw waiting(`EKS to delete ${part}`, context, {
      deletedAt: waits,
      removalId,
    });
  });
}

/**
 * Returns the error that makes deploy send a create again that EKS refused as
 * busy. It has no context, because the create made nothing.
 */
export const busyCreate = (part: string, error: unknown) =>
  new ResourceOperationPendingError(
    `Waiting for EKS to accept ${part}: ${messageOf(error)}`,
    { retryAfterMs: 20_000, cause: error },
  );
