// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetSettingOutput } from "@notation/blueprints-cloudflare/zones";
import { mapToStandardError } from "src/api/errors";
import { zones } from "src/api/zones";

export type ZoneSettingValue =
  | string
  | number
  | boolean
  | ZoneSettingValue[]
  | { [name: string]: ZoneSettingValue };

type Members = { [name: string]: ZoneSettingValue };

export type ZoneSettingKey = { ZoneId: string; SettingId: string };
export type ZoneSettingUpdateParams = { Value: ZoneSettingValue };

export type ZoneSettingSchema = {
  Key: ZoneSettingKey;
  CreateParams: ZoneSettingKey & ZoneSettingUpdateParams;
  UpdateParams: ZoneSettingUpdateParams;
  ReadResult: {};
};

const isMembers = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// State is JSON, which drops a member that is `undefined`, so each deploy would
// see a changed config.
const isValue = (value: unknown): value is ZoneSettingValue =>
  ["string", "boolean"].includes(typeof value) ||
  Number.isFinite(value) ||
  (typeof value === "object" &&
    value !== null &&
    Object.values(value).every(isValue));

const zoneSetting = resource<ZoneSettingSchema>({
  type: "cloudflare/zones/ZoneSetting",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  replaceCreatesFirst: true,
});

const zoneSettingSchema = zoneSetting.defineSchema({
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.nonEmpty("ZoneId can't be empty.")),
  },
  /** Which setting it is, such as `ssl` or `min_tls_version`. */
  SettingId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9_]+$/,
        "SettingId must be the ID of a setting in Cloudflare's API, such as min_tls_version.",
      ),
    ),
  },
  /**
   * The value. Its type depends on the setting. Most settings take `"on"` or
   * `"off"`. An object can leave members out, and deploy then keeps them.
   */
  Value: {
    propertyType: "param",
    presence: "required",
    value: v.custom<ZoneSettingValue>(
      isValue,
      "Value must be a string, a number, a boolean, a list or an object, and can't contain null or undefined.",
    ),
  },
} as const);

const keyRequest = (key: ZoneSettingKey) => ({
  zone_id: key.ZoneId,
  setting_id: key.SettingId,
});

async function getSetting(key: ZoneSettingKey): Promise<GetSettingOutput> {
  try {
    return await zones.getSetting(keyRequest(key));
  } catch (error) {
    const known = matchError(error, zones.getSetting);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        `The Cloudflare zone ${key.ZoneId} or its setting ${key.SettingId} was not found`,
      );
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns the live value in the form of the config, without the members that
 * the config leaves out.
 */
function readValue(live: unknown, desired: unknown): unknown {
  if (isMembers(live) && isMembers(desired)) {
    return Object.fromEntries(
      Object.entries(live)
        .filter(([name]) => Object.hasOwn(desired, name))
        .map(([name, value]) => [name, readValue(value, desired[name])]),
    );
  }
  // Cloudflare returns some numbers as text, such as `proxy_read_timeout`.
  const isSameNumber =
    typeof desired === "number" &&
    typeof live === "string" &&
    live.trim() !== "" &&
    Number(live) === desired;
  return isSameNumber ? desired : live;
}

/** Adds the live members that the config leaves out. */
function withLive(desired: ZoneSettingValue, live: unknown): ZoneSettingValue {
  if (!isMembers(desired) || !isMembers(live)) return desired;
  const merged: Members = { ...live };
  for (const [name, value] of Object.entries(desired)) {
    merged[name] = withLive(value, live[name]);
  }
  return merged;
}

/** Returns the path of a member that `previous` has and `desired` doesn't. */
function removedMember(
  previous: unknown,
  desired: unknown,
  path = "Value",
): string | undefined {
  if (!isMembers(previous) || !isMembers(desired)) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  for (const [name, value] of Object.entries(previous)) {
    const inner = `${path}.${name}`;
    if (!Object.hasOwn(desired, name)) return inner;
    const removed = removedMember(value, desired[name], inner);
    if (removed) return removed;
  }
  return undefined;
}

async function applyValue(
  key: ZoneSettingKey,
  live: GetSettingOutput,
  desired: ZoneSettingValue,
): Promise<void> {
  try {
    await zones.updateSetting({
      ...keyRequest(key),
      value: withLive(desired, live.value),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * One setting of a zone, such as its SSL mode. A zone always has every setting,
 * so create changes the current value, and delete leaves the value as it is.
 *
 * If the value is an object, deploy manages only the members in the config. It
 * reads the others before a change and sends them back.
 *
 * Follows the blueprint `cloudflare/zones/setting` at version 1.1.0.
 */
export const ZoneSetting = zoneSettingSchema.defineOperations({
  create: async (params) => {
    let live: GetSettingOutput;
    try {
      live = await getSetting(params);
    } catch (error) {
      if (!ResourceNotFoundError.is(error)) throw error;
      throw new Error(
        `The Cloudflare zone ${params.ZoneId} doesn't exist, or has no setting ${params.SettingId} that this API can read. Check both IDs.`,
        { cause: error },
      );
    }
    if (!live.editable) {
      throw new Error(
        `The setting ${params.SettingId} of the Cloudflare zone ${params.ZoneId} can't be changed on the plan of the zone.`,
      );
    }
    await applyValue(params, live, params.Value);
  },

  read: async (key, _context, params) => {
    const live = await getSetting(key);
    return {
      ...key,
      Value: readValue(live.value, params?.Value) as ZoneSettingValue,
    };
  },

  update: async (key, _patch, params) => {
    await applyValue(key, await getSetting(key), params.Value);
  },

  // The zone keeps the setting. Its default isn't known, and another value
  // could be less safe than the current one.
  delete: async () => {},

  rejectChange: (previous, desired) => {
    if (!desired) return undefined;
    // After a change of SettingId, the members belong to another setting.
    if (previous.SettingId !== desired.SettingId) return undefined;
    const removed = removedMember(previous.Value, desired.Value);
    return (
      removed &&
      `${removed} can't be removed, because it isn't known how Cloudflare clears it. Set it to another value instead.`
    );
  },
});

export type ZoneSettingInstance = InstanceType<typeof ZoneSetting>;
