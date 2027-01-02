// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateZoneOutput,
  GetZoneOutput,
  UpdateZoneInput,
} from "@notation/blueprints-cloudflare/zones";
import {
  values,
  type ZoneStatus,
  type ZoneType,
} from "@notation/blueprints-cloudflare/zones/zone";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { zones } from "src/api/zones";
import { refuseUnset } from "src/resources/refuse-unset";

export type ZoneKey = { ZoneId: string };

export type ZoneUpdateParams = {
  Type?: ZoneType;
  Paused?: boolean;
  VanityNameServers?: string[];
  AllowDelete?: boolean;
};

export type ZoneCreateParams = ZoneUpdateParams & {
  AccountId: string;
  ZoneName: string;
};

export type ZoneReadResult = {
  Status: ZoneStatus;
  NameServers: string[];
  OriginalNameServers?: string[];
  VerificationKey?: string;
  CnameSuffix?: string;
};

export type ZoneSchema = {
  Key: ZoneKey;
  CreateParams: ZoneCreateParams;
  UpdateParams: ZoneUpdateParams;
  ReadResult: ZoneReadResult;
};

const zone = resource<ZoneSchema>({
  type: "cloudflare/zones/Zone",
  provider: "@notation/cloudflare/resources",
  deletes: "the zone with its DNS records and settings",
  untested: true,
});

const zoneSchema = zone.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: () =>
      "A zone can't move to another account with deploy. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  ZoneId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The domain, such as `example.com`. */
  ZoneName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: () =>
      "A zone can't get another name, and deploy doesn't replace a zone, because that takes its domain down. Declare a second Zone instead.",
    value: v.pipe(
      v.string(),
      v.maxLength(253),
      v.regex(
        /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/,
        "ZoneName must be a domain in lowercase, without a dot at its end, and in Punycode if it has other letters than a to z.",
      ),
    ),
  },
  /**
   * Who serves the zone's DNS: Cloudflare (`full`), another provider
   * (`partial`), or Cloudflare with records that it copies from another
   * provider (`secondary`). `internal` is for a zone of Internal DNS.
   * Cloudflare chooses `full` if it is left out.
   *
   * Deploy sets it only for a new zone.
   */
  Type: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.type),
  },
  /**
   * Whether Cloudflare only answers DNS for the zone, without its proxy,
   * security and performance features.
   */
  Paused: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Names of your own for the zone's name servers. */
  VanityNameServers: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /**
   * Lets deploy and destroy delete the zone. Deploy it before you remove the
   * zone, because a delete follows the last deploy.
   */
  AllowDelete: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether the zone is in use. A new zone is `pending`. */
  Status: {
    propertyType: "computed",
    presence: "required",
    value: v.picklist(values.status),
  },
  /** The name servers to set at the registrar of the domain. */
  NameServers: {
    propertyType: "computed",
    presence: "required",
    value: v.array(v.string()),
  },
  /** The name servers of the domain before it moved to Cloudflare. */
  OriginalNameServers: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
  /** The value of the public TXT record that activates a `partial` zone. */
  VerificationKey: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The suffix of the host names that a `partial` zone points to. */
  CnameSuffix: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/** Returns the zone, or `undefined` if it doesn't exist. */
async function getZone(key: ZoneKey): Promise<GetZoneOutput | undefined> {
  try {
    return await zones.getZone({ zone_id: key.ZoneId });
  } catch (error) {
    // A token without access gets the same code with another message, which
    // `matchError` tells apart.
    const known = matchError(error, zones.getZone);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const exists = (name: string, id: string) =>
  new Error(
    `The Cloudflare zone ${name} (${id}) exists already. Deploy doesn't take over a zone that it didn't create. Leave Zone out of your code, and pass this ID as the ZoneId of other resources. If an earlier deploy that stopped made the zone, and nothing uses it, you can delete it in the Cloudflare dashboard and deploy again.`,
  );

/** Throws if the token can see a zone with the name, also in another account. */
async function checkUnused(name: string): Promise<void> {
  let found;
  try {
    found = await zones.listZones({ name });
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, zones.listZones),
    });
  }
  const match = found.result.find((zone) => zone.name?.toLowerCase() === name);
  if (match) throw exists(name, match.id);
}

const HOUR_MS = 3_600_000;

/**
 * Untested. Replacement is disabled. A domain in a Cloudflare account, whose
 * DNS and traffic Cloudflare serves.
 *
 * Create fails if the zone exists already. A delete takes the domain down, so
 * it fails unless the last deploy had `AllowDelete: true`.
 *
 * Follows the blueprint `cloudflare/zones/zone` at version 1.1.0.
 */
export const Zone = zoneSchema.defineOperations({
  // There is no `find`, because deploy would take over the zone that it
  // returns.
  create: async (params) => {
    // Cloudflare sets these only on an existing zone. If that call failed,
    // deploy would lose the ID of the new zone.
    if (params.Paused || params.VanityNameServers?.length) {
      throw new Error(
        "Cloudflare can't create a zone with Paused or VanityNameServers. Deploy the zone without them first, and then add them.",
      );
    }
    await checkUnused(params.ZoneName);
    const startedAt = Date.now();
    let output: CreateZoneOutput;
    try {
      output = await zones.createZone({
        account: { id: params.AccountId },
        name: params.ZoneName,
        type: params.Type,
      });
    } catch (error) {
      const known = matchError(error);
      // Deploy would take over the zone after a ResourceAlreadyExistsError.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
    // The list leaves out a zone that the token can't read, and it isn't known
    // if Cloudflare then returns that zone. The clocks can differ.
    if (Date.parse(output.created_on) < startedAt - HOUR_MS) {
      throw exists(params.ZoneName, output.id);
    }
    return { ZoneId: output.id };
  },

  read: async (key, _context, params) => {
    const live = await getZone(key);
    if (!live) throw new ResourceNotFoundError("The zone was not found");
    return {
      ...key,
      Type: live.type,
      Paused: live.paused,
      VanityNameServers: live.vanity_name_servers ?? [],
      // Only Notation has it.
      AllowDelete: params?.AllowDelete,
      Status: live.status,
      NameServers: live.name_servers,
      OriginalNameServers: live.original_name_servers ?? undefined,
      VerificationKey: live.verification_key,
      CnameSuffix: live.cname_suffix,
    };
  },

  // Cloudflare changes one member in each request, and keeps the others.
  update: async (key, _patch, params) => {
    const live = await getZone(key);
    if (!live) throw new ResourceNotFoundError("The zone was not found");
    if (params.Type !== undefined && params.Type !== live.type) {
      throw new Error(
        `The Cloudflare zone ${live.name} has the type ${live.type}, and your code has ${params.Type}. Deploy doesn't change the type, because the domain could go down until its name servers match. Change it in the Cloudflare dashboard, or correct your code. Then deploy again.`,
      );
    }
    const changes: Omit<UpdateZoneInput, "zone_id">[] = [];
    const servers = params.VanityNameServers;
    if (servers && servers.join() !== (live.vanity_name_servers ?? []).join()) {
      changes.push({ vanity_name_servers: servers });
    }
    if (params.Paused !== undefined && params.Paused !== live.paused) {
      changes.push({ paused: params.Paused });
    }
    try {
      for (const change of changes) {
        await zones.updateZone({ zone_id: key.ZoneId, ...change });
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key, state) => {
    const live = await getZone(key);
    if (!live) return;
    if (!state.AllowDelete) throw new Error(refuseDelete(live.name));
    try {
      await zones.deleteZone({ zone_id: key.ZoneId });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  // `notation destroy` doesn't call this, so delete checks it too.
  rejectChange: (previous, desired) => {
    if (!desired) {
      return previous.AllowDelete ? undefined : refuseDelete(previous.ZoneName);
    }
    return refuseUnset<ZoneUpdateParams>(previous, desired, [
      "Type",
      "Paused",
      "VanityNameServers",
    ]);
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

const refuseDelete = (name = "") =>
  `Deploy doesn't delete the Cloudflare zone ${name}, because that takes its domain down. To delete it anyway, set AllowDelete: true and deploy, and then remove the zone.`;

export type ZoneInstance = InstanceType<typeof Zone>;
