// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { mapToStandardError } from "src/api/errors";
import { zones } from "src/api/zones";

export type ZoneHoldKey = { ZoneId: string };

export type ZoneHoldUpdateParams = {
  Hold: boolean;
  IncludeSubdomains?: boolean;
};

export type ZoneHoldSchema = {
  Key: ZoneHoldKey;
  CreateParams: ZoneHoldKey & ZoneHoldUpdateParams;
  UpdateParams: ZoneHoldUpdateParams;
  ReadResult: {};
};

const zoneHold = resource<ZoneHoldSchema>({
  type: "cloudflare/zones/ZoneHold",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  untested: true,
});

const zoneHoldSchema = zoneHold.defineSchema({
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    rejectReplace: () =>
      "A hold can't move to another zone. Declare a second ZoneHold instead.",
    value: v.pipe(v.string(), v.nonEmpty("ZoneId can't be empty.")),
  },
  /** Whether the hold is on. `false` releases it until someone turns it on. */
  Hold: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * Whether the hold also covers the names below the zone's name, and custom
   * host names. Without it, deploy keeps the current value.
   */
  IncludeSubdomains: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const);

async function getHold(key: ZoneHoldKey) {
  try {
    return await zones.getHold({ zone_id: key.ZoneId });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

async function applyHold(
  key: ZoneHoldKey,
  { Hold, IncludeSubdomains }: ZoneHoldUpdateParams,
): Promise<void> {
  if (!Hold && IncludeSubdomains !== undefined) {
    throw new Error(
      "IncludeSubdomains needs a hold that is on. Remove it, or set Hold to true.",
    );
  }
  const live = await getHold(key);
  const zone_id = key.ZoneId;
  const include_subdomains = IncludeSubdomains ?? live.include_subdomains;
  if (
    live.hold === Hold &&
    (!Hold || live.include_subdomains === include_subdomains)
  ) {
    return;
  }
  let result;
  try {
    if (!Hold) result = await zones.deleteHold({ zone_id });
    else if (!live.hold) {
      result = await zones.createHold({ zone_id, include_subdomains });
    } else {
      result = await zones.updateHold({ zone_id, include_subdomains });
    }
  } catch (error) {
    throw mapToStandardError(error);
  }
  // It isn't known if the PATCH keeps the hold as it is.
  if (result.hold !== Hold) {
    throw new Error(
      `The hold of the Cloudflare zone ${zone_id} is ${result.hold ? "on" : "off"} after the change, and it should be ${Hold ? "on" : "off"}. Check it in the Cloudflare dashboard, and deploy again.`,
    );
  }
}

/**
 * Untested. Replacement is disabled. The hold of a zone, which stops other
 * accounts from adding a zone with its name. Only an Enterprise zone can have
 * one, and it is on from the start. So create changes the current hold, and
 * delete leaves it as it is.
 *
 * Deploy doesn't manage the time at which a released hold comes on again.
 *
 * Follows the blueprint `cloudflare/zones/hold` at version 1.0.1.
 */
export const ZoneHold = zoneHoldSchema.defineOperations({
  create: (params) => applyHold(params, params),

  read: async (key) => {
    const live = await getHold(key);
    return {
      ...key,
      Hold: live.hold,
      IncludeSubdomains: live.include_subdomains,
    };
  },

  update: (key, _patch, params) => applyHold(key, params),

  // Without the hold, another account could take the name of the zone.
  delete: async () => {},
});

export type ZoneHoldInstance = InstanceType<typeof ZoneHold>;
