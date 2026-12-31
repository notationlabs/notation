// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  CreateSiteInput,
  EditSiteInput,
  GetSiteOutput,
} from "@notation/blueprints-cloudflare/magic-transit";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { magicTransit } from "src/api/magic-transit";
import { refuseUnset } from "src/resources/refuse-unset";

export type MagicTransitSiteKey = {
  AccountId: string;
  SiteId: string;
};

export type MagicTransitSiteCreateParams = {
  AccountId: string;
  ConnectorId?: string;
  Description?: string;
  HaMode?: boolean;
  Location?: v.InferOutput<(typeof magicTransitSiteItems)["Location"]["value"]>;
  SiteName: string;
  SecondaryConnectorId?: string;
};

export type MagicTransitSiteUpdateParams = {
  ConnectorId?: string;
  Description?: string;
  HaMode?: boolean;
  Location?: v.InferOutput<(typeof magicTransitSiteItems)["Location"]["value"]>;
  SiteName: string;
  SecondaryConnectorId?: string;
};

export type MagicTransitSiteReadResult = {};

export type MagicTransitSiteSchema = {
  Key: MagicTransitSiteKey;
  CreateParams: MagicTransitSiteCreateParams;
  UpdateParams: MagicTransitSiteUpdateParams;
  ReadResult: MagicTransitSiteReadResult;
};

const magicTransitSite = resource<MagicTransitSiteSchema>({
  type: "cloudflare/magic-transit/MagicTransitSite",
  provider: "@notation/cloudflare/resources",
  deletes: "LANs, WANs, ACLs and other settings",
  untested: true,
});

const magicTransitSiteItems = {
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
      "A site can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** Identifier */
  SiteId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** ID of the connector at the site. */
  ConnectorId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Site high availability mode. */
  HaMode: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Location of site in latitude and longitude. */
  Location: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** Latitude */
      lat: v.string(),
      /** Longitude */
      lon: v.string(),
    }),
  },
  /** The name of the site. */
  SiteName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** ID of the second connector, for a high availability site. */
  SecondaryConnectorId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
} as const;

const createRequest = (
  params: MagicTransitSiteCreateParams,
): CreateSiteInput => ({
  account_id: params.AccountId,
  connector_id: params.ConnectorId,
  description: params.Description,
  ha_mode: params.HaMode,
  location: params.Location,
  name: params.SiteName,
  secondary_connector_id: params.SecondaryConnectorId,
});

// A PATCH, so that a param that code doesn't set isn't part of the change.
const updateRequest = (
  key: MagicTransitSiteKey,
  params: MagicTransitSiteUpdateParams,
): EditSiteInput => ({
  site_id: key.SiteId,
  account_id: key.AccountId,
  connector_id: params.ConnectorId,
  description: params.Description,
  ha_mode: params.HaMode,
  location: params.Location,
  name: params.SiteName,
  secondary_connector_id: params.SecondaryConnectorId,
});

const keyRequest = (key: MagicTransitSiteKey) => ({
  site_id: key.SiteId,
  account_id: key.AccountId,
});

const readParams = (output: NonNullable<GetSiteOutput>) => ({
  ConnectorId: output.connector_id,
  Description: output.description,
  HaMode: output.ha_mode,
  Location: output.location,
  SiteName: output.name,
  SecondaryConnectorId: output.secondary_connector_id,
});

/**
 * Untested. Replacement is disabled. Configures an appliance site and its
 * primary and secondary connectors.
 *
 * Follows the blueprint `cloudflare/magic-transit/site` at version 1.0.0.
 */
export const MagicTransitSite = magicTransitSite
  .defineSchema(magicTransitSiteItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await magicTransit.createSite(createRequest(params));
        if (output == null || output.id == null || output.id === "") {
          throw new Error(
            "Create did not return SiteId. Check the provider before retrying.",
          );
        }
        return { SiteId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      let output: GetSiteOutput | undefined;
      try {
        output = await magicTransit.getSite(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.getSite) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError("MagicTransitSite was not found");
      }
      return { ...key, ...readParams(output) };
    },

    update: async (key, _patch, params) => {
      try {
        await magicTransit.editSite(updateRequest(key, params));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await magicTransit.deleteSite(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.deleteSite) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),

    rejectChange: (previous, desired) =>
      refuseUnset(previous, desired, [
        "ConnectorId",
        "Description",
        "HaMode",
        "Location",
        "SecondaryConnectorId",
      ]),
  });

export type MagicTransitSiteInstance = InstanceType<typeof MagicTransitSite>;
