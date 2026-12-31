// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  CreateSiteAclInput,
  EditSiteAclInput,
  GetSiteAclOutput,
} from "@notation/blueprints-cloudflare/magic-transit";
import { values } from "@notation/blueprints-cloudflare/magic-transit/site-acl";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { magicTransit } from "src/api/magic-transit";
import { refuseUnset } from "src/resources/refuse-unset";

// It isn't known whether an empty list matches everything or nothing.
const nonEmptyList = <T>(item: v.GenericSchema<T>) =>
  v.pipe(
    v.array(item),
    v.minLength(1, "Leave the list out instead of leaving it empty."),
  );

const lanSchema = v.strictObject({
  /** The ID of the LAN. */
  lan_id: v.string(),
  /** The ports that the ACL covers. */
  ports: v.exactOptional(nonEmptyList(v.pipe(v.number(), v.integer()))),
  /** The port ranges that the ACL covers. */
  port_ranges: v.exactOptional(nonEmptyList(v.string())),
  /** The subnets of the LAN that the ACL covers. */
  subnets: v.exactOptional(nonEmptyList(v.string())),
});

export type MagicTransitSiteAclLan = v.InferOutput<typeof lanSchema>;

export type MagicTransitSiteAclKey = {
  AccountId: string;
  SiteId: string;
  SiteAclId: string;
};

export type MagicTransitSiteAclCreateParams = {
  AccountId: string;
  SiteId: string;
  Description?: string;
  ForwardLocally?: boolean;
  Lan1: MagicTransitSiteAclLan;
  Lan2: MagicTransitSiteAclLan;
  SiteAclName: string;
  Protocols?: Array<(typeof values)["protocols"][number]>;
  Unidirectional?: boolean;
};

export type MagicTransitSiteAclUpdateParams = {
  Description?: string;
  ForwardLocally?: boolean;
  Lan1: MagicTransitSiteAclLan;
  Lan2: MagicTransitSiteAclLan;
  SiteAclName: string;
  Protocols?: Array<(typeof values)["protocols"][number]>;
  Unidirectional?: boolean;
};

export type MagicTransitSiteAclReadResult = {};

export type MagicTransitSiteAclSchema = {
  Key: MagicTransitSiteAclKey;
  CreateParams: MagicTransitSiteAclCreateParams;
  UpdateParams: MagicTransitSiteAclUpdateParams;
  ReadResult: MagicTransitSiteAclReadResult;
};

const magicTransitSiteAcl = resource<MagicTransitSiteAclSchema>({
  type: "cloudflare/magic-transit/MagicTransitSiteAcl",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  untested: true,
});

const magicTransitSiteAclItems = {
  /**
   * Identifier
   *
   * Constraint: at most 32 characters
   */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "An ACL can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /**
   * Identifier
   *
   * Constraint: at most 32 characters
   */
  SiteId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /** Identifier */
  SiteAclId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Description for the ACL. */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The desired forwarding action for this ACL policy. */
  ForwardLocally: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** One side of the traffic. */
  Lan1: {
    propertyType: "param",
    presence: "required",
    value: lanSchema,
  },
  /** The other side of the traffic. */
  Lan2: {
    propertyType: "param",
    presence: "required",
    value: lanSchema,
  },
  /** The name of the ACL. */
  SiteAclName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  Protocols: {
    propertyType: "param",
    presence: "optional",
    value: nonEmptyList(v.picklist(values.protocols)),
  },
  /** The desired traffic direction for this ACL policy. */
  Unidirectional: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const;

const createRequest = (
  params: MagicTransitSiteAclCreateParams,
): CreateSiteAclInput => ({
  account_id: params.AccountId,
  site_id: params.SiteId,
  description: params.Description,
  forward_locally: params.ForwardLocally,
  lan_1: params.Lan1,
  lan_2: params.Lan2,
  name: params.SiteAclName,
  protocols: params.Protocols,
  unidirectional: params.Unidirectional,
});

// A PATCH, so that a param that code doesn't set isn't part of the change.
const updateRequest = (
  key: MagicTransitSiteAclKey,
  params: MagicTransitSiteAclUpdateParams,
): EditSiteAclInput => ({
  site_id: key.SiteId,
  account_id: key.AccountId,
  acl_id: key.SiteAclId,
  description: params.Description,
  forward_locally: params.ForwardLocally,
  lan_1: params.Lan1,
  lan_2: params.Lan2,
  name: params.SiteAclName,
  protocols: params.Protocols,
  unidirectional: params.Unidirectional,
});

const keyRequest = (key: MagicTransitSiteAclKey) => ({
  site_id: key.SiteId,
  account_id: key.AccountId,
  acl_id: key.SiteAclId,
});

const LAN_LISTS = ["ports", "port_ranges", "subnets"] as const;

/**
 * Returns what Cloudflare has for the members that code sets. Cloudflare can
 * also return `lan_name` and lists that code leaves out, and comparing them
 * would plan the same change on every deploy.
 */
function readLan(
  output: NonNullable<GetSiteAclOutput>["lan_1"],
  desired: MagicTransitSiteAclLan | undefined,
): MagicTransitSiteAclLan | undefined {
  if (!output) return undefined;
  const lan: Record<string, unknown> = { lan_id: output.lan_id };
  for (const list of LAN_LISTS) {
    if (desired?.[list] !== undefined) lan[list] = output[list];
  }
  return lan as MagicTransitSiteAclLan;
}

const readParams = (
  output: NonNullable<GetSiteAclOutput>,
  desired: MagicTransitSiteAclCreateParams | undefined,
) => ({
  Description: output.description,
  ForwardLocally: output.forward_locally,
  Lan1: readLan(output.lan_1, desired?.Lan1),
  Lan2: readLan(output.lan_2, desired?.Lan2),
  SiteAclName: output.name,
  Protocols: output.protocols,
  Unidirectional: output.unidirectional,
});

/**
 * Untested. Replacement is disabled. Controls traffic between LANs on an
 * appliance site.
 *
 * Follows the blueprint `cloudflare/magic-transit/site-acl` at version 1.0.0.
 */
export const MagicTransitSiteAcl = magicTransitSiteAcl
  .defineSchema(magicTransitSiteAclItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await magicTransit.createSiteAcl(createRequest(params));
        if (output == null || output.id == null || output.id === "") {
          throw new Error(
            "Create did not return SiteAclId. Check the provider before retrying.",
          );
        }
        return { SiteAclId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      let output: GetSiteAclOutput | undefined;
      try {
        output = await magicTransit.getSiteAcl(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.getSiteAcl) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError("MagicTransitSiteAcl was not found");
      }
      return { ...key, ...readParams(output, params) };
    },

    update: async (key, _patch, params) => {
      try {
        await magicTransit.editSiteAcl(updateRequest(key, params));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await magicTransit.deleteSiteAcl(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.deleteSiteAcl) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),

    rejectChange: (previous, desired) => {
      const message = refuseUnset(previous, desired, [
        "Description",
        "ForwardLocally",
        "Protocols",
        "Unidirectional",
      ]);
      if (message || !desired) return message;
      // An ACL without one of these lists can cover more traffic, so deploy
      // must not report a removal that Cloudflare may have ignored.
      for (const name of ["Lan1", "Lan2"] as const) {
        const before = previous[name];
        const after = desired[name];
        if (!before || isUnknownAfterApply(after)) continue;
        const unset = refuseUnset(before, after, LAN_LISTS);
        if (unset) return `${name}.${unset}`;
      }
      return undefined;
    },
  });

export type MagicTransitSiteAclInstance = InstanceType<
  typeof MagicTransitSiteAcl
>;
