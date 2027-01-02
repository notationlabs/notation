import {
  isPlainObject,
  isUnknownAfterApply,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { settingsToSend } from "src/resources/utils/settings";
import { waiting } from "src/resources/utils/wait";

export type Context = ResourceOperationContext | undefined;

/** How often a resource can look unchanged after the call that changes it. */
export const STALE_READS = 3;

/**
 * Like `waiting`, but waits longer after the first ten attempts, because a
 * change of a domain can take more than half an hour.
 */
export function waitingLong(
  reason: string,
  context: Context,
  done: ResourceOperationContext = {},
): ResourceOperationPendingError {
  const error = waiting(reason, context, done);
  return Number(context?.waits ?? 0) < 10
    ? error
    : new ResourceOperationPendingError(error.message, {
        retryAfterMs: 180_000,
        callbackContext: error.callbackContext,
      });
}

/** How many waits have passed since the one whose number `name` has. */
export const waitsSince = (context: Context, name: string) =>
  Number(context?.waits ?? 0) - Number(context?.[name] ?? 0);

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A switch, and the members next to it that mean nothing while it is off. */
const SWITCHES: Record<string, string[] | "others"> = {
  Enabled: "others",
  EBSEnabled: "others",
  EnabledAPIAccess: "others",
  DedicatedMasterEnabled: ["DedicatedMasterType", "DedicatedMasterCount"],
  WarmEnabled: ["WarmType", "WarmCount"],
  ZoneAwarenessEnabled: ["ZoneAwarenessConfig"],
  CustomEndpointEnabled: ["CustomEndpoint", "CustomEndpointCertificateArn"],
};

const isOff = (value: unknown) =>
  isPlainObject(value) &&
  Object.entries(value).some(
    ([name, member]) => SWITCHES[name] === "others" && member === false,
  );

/** The members of `value` that its switches turn off. */
const unusedMembers = (value: Record<string, unknown>, names: string[]) =>
  Object.entries(SWITCHES).flatMap(([name, members]) =>
    value[name] !== false
      ? []
      : members === "others"
        ? names.filter((other) => other !== name)
        : members,
  );

/** The members that a change from `previous` to `desired` can leave out. */
const droppedMembers = (
  previous: Record<string, unknown>,
  desired: Record<string, unknown>,
) => {
  const names = Object.keys(previous);
  return [
    ...unusedMembers(previous, names),
    ...unusedMembers(desired, names),
    // Not every volume type accepts these.
    ...(desired.VolumeType !== undefined &&
    previous.VolumeType !== desired.VolumeType
      ? ["Iops", "Throughput"]
      : []),
  ];
};

/**
 * Returns the path of the first setting that `previous` has and `desired` lacks.
 * AWS doesn't say what an update does to a setting that it leaves out. A
 * setting that is off can go, and so can what belongs to it.
 */
export function removedSetting(
  previous: unknown,
  desired: unknown,
  path: string,
): string | undefined {
  if (previous === undefined || previous === null) return undefined;
  if (isUnknownAfterApply(previous) || isUnknownAfterApply(desired)) return;
  if (desired === undefined || desired === null) {
    return isOff(previous) ? undefined : path;
  }
  if (!isPlainObject(previous) || !isPlainObject(desired)) return undefined;
  const dropped = droppedMembers(previous, desired);
  for (const [name, value] of Object.entries(previous)) {
    if (dropped.includes(name)) continue;
    const removed = removedSetting(value, desired[name], `${path}.${name}`);
    if (removed) return removed;
  }
  return undefined;
}

export const removedMessage = (path: string) =>
  `AWS doesn't say how to remove ${path}. Set it to the value that you want instead of removing it.`;

/**
 * Returns the setting to send: the value of config, with the live members that
 * config leaves out, because it isn't documented that AWS keeps them.
 */
export function withLive<T>(live: unknown, wanted: T): T {
  const kept = withoutDropped(live, wanted);
  return settingsToSend(["value"], { value: kept }, {}, { value: wanted })
    .value as T;
}

function withoutDropped(live: unknown, wanted: unknown): unknown {
  if (!isPlainObject(live) || !isPlainObject(wanted)) return live;
  const dropped = droppedMembers(live, wanted);
  return Object.fromEntries(
    Object.entries(live).flatMap(([name, value]) =>
      dropped.includes(name)
        ? []
        : [[name, withoutDropped(value, wanted[name])]],
    ),
  );
}
