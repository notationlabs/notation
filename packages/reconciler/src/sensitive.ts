import { isDeepStrictEqual } from "node:util";
import {
  MissingSensitiveValue,
  containsSensitiveMarker,
  deployLookup,
  hideSensitive,
  isCredentialMarker,
  isDerived,
  isOutputRef,
  isOwnPhysicalName,
  isSensitiveMarker,
  isUnknownAfterApply,
  mapSensitiveMarkers,
  mapSensitiveValues,
  resolveOutputRefs,
  revealSensitive,
  type BaseResource,
  type DurableObject,
  type Schema,
  type SensitiveSubject,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import {
  SCRUBBED,
  scrubError,
  scrubSecretValues,
  valueScrubber,
} from "@notation/utils";
import type { ResourceRecord } from "./durable/stores";
import {
  resolveRecordClass,
  workflowRegistry,
  type ResourceRegistry,
} from "./resource-registry";

/**
 * Removes values that a provider echoes in a diagnostic. Keep these local
 * to the call. An environment variable as short as "1" would otherwise
 * obscure unrelated errors for the rest of the process.
 */
export function messageScrubber(
  schema: Schema,
  ...records: (Record<string, unknown> | undefined | null)[]
) {
  const values = new Set<string>();
  const seen = new WeakSet<object>();
  function collect(value: unknown): void {
    if (value == null || value === "") return;
    if (isCredentialMarker(value) || isUnknownAfterApply(value)) return;
    if (isSensitiveMarker(value)) return;
    // The config of a resource has refs, which hold no value of the field.
    // Their own fields, such as the kind "credential", are ordinary words.
    if (isOutputRef(value) || isOwnPhysicalName(value)) return;
    if (isDerived(value)) return value["~inputs"].forEach(collect);
    if (typeof value === "object") {
      if (seen.has(value)) return;
      seen.add(value);
    }
    if (value instanceof Map || value instanceof Set) {
      for (const entry of value) collect(entry);
    } else if (value instanceof Date || value instanceof Error) {
      collect(String(value));
    } else if (typeof value === "object") {
      Object.values(value).forEach(collect);
    } else {
      values.add(String(value));
    }
  }
  for (const [name, item] of Object.entries(schema)) {
    if (!item.sensitive) continue;
    for (const record of records) {
      mapSensitiveValues(item, revealSensitive(record?.[name]), collect);
    }
  }
  const scrub = valueScrubber(values);
  return (message: string) => scrub(scrubSecretValues(message));
}

/** Plan also prints the failure after it has printed the operation event. */
export function scrubFailure(error: unknown, scrub: (text: string) => string) {
  if (!(error instanceof Error)) {
    const message = String(error);
    const safe = scrub(message);
    return safe === message ? error : safe;
  }
  const message = scrub(error.message);
  const name = scrub(error.name);
  if (message === error.message && name === error.name) return error;
  const safe = new Error(message);
  safe.name = name;
  return safe;
}

/** The records that `hideRecord` can look up a schema for. */
type HideOptions = { resources: BaseResource[]; registry?: ResourceRegistry };

export type HideRecord = <R extends ResourceRecord | StateNode>(record: R) => R;

/**
 * Returns a function that copies a state record, with a marker in place of
 * each sensitive value. A record from before state had markers holds the
 * values. A record whose class can't be loaded stays as it is, because only
 * the class knows what is sensitive. Returns the record itself if it holds no
 * such value.
 */
export function recordHider(opts: HideOptions): HideRecord {
  const registry = workflowRegistry(opts);
  return (record) => {
    const declared = opts.resources.find(
      ({ id, type }) => id === record.id && type === record.type,
    );
    declared?.protectSensitiveRefs();
    const subject = {
      qualifiedId: declared?.qualifiedId ?? record.id,
      schema: declared?.schema ?? resolveRecordClass(registry, record)?.schema,
    };
    if (!Object.values(subject.schema ?? {}).some((item) => item.sensitive)) {
      return record;
    }
    const hide = <C extends Pick<StateNode, "config" | "params" | "output">>(
      copy: C,
    ): C => ({
      ...copy,
      config: hideSensitive(subject as SensitiveSubject, copy.config),
      params: hideSensitive(subject as SensitiveSubject, copy.params),
      output: hideSensitive(subject as SensitiveSubject, copy.output),
    });
    const hidden = {
      ...hide(record),
      ...(record.retired ? { retired: record.retired.map(hide) } : {}),
    };
    return isDeepStrictEqual(hidden, record) ? record : hidden;
  };
}

/**
 * The schema to compare params with. A `default` is hidden if the params
 * are, so that an unset param still equals one that is set to the default.
 */
export function comparedSchema(
  resource: BaseResource,
  ...params: Record<string, unknown>[]
): Schema {
  const defaults = Object.fromEntries(
    Object.entries(resource.schema).flatMap(([name, item]) =>
      item.sensitive && item.propertyType === "param" && item.default != null
        ? [[name, item.default]]
        : [],
    ),
  );
  if (!Object.keys(defaults).length || !params.some(containsSensitiveMarker)) {
    return resource.schema;
  }
  return {
    ...resource.schema,
    ...Object.fromEntries(
      Object.entries(hideSensitive(resource, defaults)).map(([name, value]) => [
        name,
        { ...resource.schema[name]!, default: value } as Schema[string],
      ]),
    ),
  };
}

/** The values to send to the provider. Throws if the process lacks one. */
export function revealForCall<T>(resource: { id: string }, values: T): T {
  return revealSensitive(values, () => {
    throw new Error(
      `A sensitive value of ${resource.id} changed after this deploy computed its params. Start a new deploy.`,
    );
  });
}

/**
 * The params for a check of a change, such as `rejectChange`. A value that is
 * only in state stays a marker, which a message shows as `<hidden>`.
 */
export function revealForCheck<T>(values: T): T {
  return maskMarkers(revealSensitive(values));
}

/**
 * Makes each marker read as `<hidden>` in a message. `deletes` gets the
 * params like this and never a value, because state keeps the text that it
 * returns, and an approval must match it in a process with other values.
 */
export function maskMarkers<T>(values: T): T {
  return mapSensitiveMarkers(values, (marker) =>
    Object.defineProperty({ ...marker }, "toString", { value: () => SCRUBBED }),
  );
}

/**
 * The params for a lookup of the resource that an earlier create may have
 * made. A lookup by a hash would find nothing, and deploy would create the
 * resource twice, so reading a value that the process lacks throws.
 */
export function revealForLookup(
  resource: BaseResource,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return guardMarkers(revealSensitive(params), (name) => {
    throw new Error(
      `Cannot look up the unfinished create of ${resource.id}: state has only a hash of ${name}, and its value is not in the code. Set ${name} in the code to the value that the create used and deploy, or delete the resource at the provider.`,
    );
  });
}

/** Copies `values`, and calls `onRead` when a field with a marker is read. */
function guardMarkers(
  values: Record<string, unknown>,
  onRead: (name: string) => never,
): Record<string, unknown> {
  const guarded = { ...values };
  for (const [name, value] of Object.entries(values)) {
    if (!containsSensitiveMarker(value)) continue;
    Object.defineProperty(guarded, name, {
      enumerable: true,
      get: () => onRead(name),
    });
  }
  return guarded;
}

/** The public URLs to record. A URL that takes a sensitive value is not one. */
export function recordedUrls(
  resource: BaseResource,
  record: { params: Record<string, unknown>; output: Record<string, unknown> },
): string[] {
  let readsSensitive = false;
  const guard = (values: Record<string, unknown>) =>
    guardMarkers(values, () => {
      readsSensitive = true;
      throw new Error("A public URL cannot take a sensitive value.");
    });
  try {
    return (
      resource.publicUrls?.({
        params: guard(record.params),
        output: guard(record.output),
      }) ?? []
    );
  } catch (error) {
    if (readsSensitive) return [];
    throw error;
  }
}

/**
 * The config to record: the outputs in place of its refs, and markers in place
 * of its sensitive values. A field whose value this process never had, as in
 * a redelivery, is taken from `params`.
 */
export function recordedConfig(
  resource: BaseResource,
  params: Record<string, unknown>,
): DurableObject {
  const config = Object.fromEntries(
    Object.entries(resource.config as Record<string, unknown>).map(
      ([name, value]) => {
        try {
          return [name, resolveOutputRefs(value, deployLookup)];
        } catch (error) {
          if (!(error instanceof MissingSensitiveValue)) throw error;
          return [name, params[name]];
        }
      },
    ),
  );
  return hideSensitive(resource, config) as DurableObject;
}

/**
 * Removes the values that `scrub` knows from the error of a call, before a
 * step records it. What the engine reads in an error stays as it is: a value
 * can be an ordinary word, such as the phase in a `callbackContext`.
 */
export function scrubCallError<E>(error: E, scrub: (text: string) => string) {
  return scrubError(scrubError(error), scrub, [
    "_tag",
    "name",
    "code",
    "callbackContext",
    "sentVersions",
  ]);
}
