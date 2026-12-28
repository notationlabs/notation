import {
  findCredentialMarkers,
  sameValue,
  withDefaults,
  type BaseResource,
  type DurableValue,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import type { UpdateResourceParams } from "./operations/operation.types";

function lagMs(resource: BaseResource, field: string): number {
  const item = resource.schema[field];
  if (
    item?.propertyType !== "param" ||
    item.sensitive ||
    item.hidden ||
    item.volatile
  ) {
    return 0;
  }
  const lag = resource.readLag;
  return (typeof lag === "function" ? lag(field) : (lag ?? 0)) * 1000;
}

/** Each field keeps its own deadline across updates to other fields. */
export function recentUpdates(
  { resource, prior, recordedParams, patch }: UpdateResourceParams,
  at: number,
): Pick<StateNode, "recentUpdates"> {
  if (!resource.readLag) return {};
  const updates: NonNullable<StateNode["recentUpdates"]> = {};
  for (const [field, entry] of Object.entries(prior?.recentUpdates ?? {})) {
    if (
      !Object.hasOwn(patch, field) &&
      at - entry.at < lagMs(resource, field)
    ) {
      updates[field] = entry;
    }
  }

  const before = withDefaults(resource.schema, recordedParams);
  for (const [field, value] of Object.entries(patch)) {
    if (
      lagMs(resource, field) <= 0 ||
      prior?.pendingUpdate?.fields.includes(field)
    ) {
      continue;
    }
    const previous =
      before[field] === undefined ? prior?.output[field] : before[field];
    if (
      previous === undefined ||
      sameValue(previous, value) ||
      findCredentialMarkers(previous).length ||
      findCredentialMarkers(value).length
    ) {
      continue;
    }
    updates[field] = { at, previous: previous as DurableValue };
  }
  return Object.keys(updates).length ? { recentUpdates: updates } : {};
}

export function isLaggingRead(
  resource: BaseResource,
  field: string,
  value: unknown,
  entry: NonNullable<StateNode["recentUpdates"]>[string],
  readAt: number,
): boolean {
  const age = readAt - entry.at;
  return (
    age >= 0 && age < lagMs(resource, field) && sameValue(value, entry.previous)
  );
}
