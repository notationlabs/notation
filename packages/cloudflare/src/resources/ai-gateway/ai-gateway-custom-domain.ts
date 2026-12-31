// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { CreateCustomDomainInput } from "@notation/blueprints-cloudflare/ai-gateway";
import { values } from "@notation/blueprints-cloudflare/ai-gateway/custom-domain";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { aiGateway } from "src/api/ai-gateway";

export type AiGatewayCustomDomainKey = {
  AccountId: string;
  GatewayId: string;
  Hostname: string;
  CnameTarget: string;
};

export type AiGatewayCustomDomainCreateParams = {
  AccountId: string;
  GatewayId: string;
  Hostname: string;
  MinTLS?: (typeof values)["minTLS"][number];
  ZoneId: string;
};

export type AiGatewayCustomDomainUpdateParams = {};

export type AiGatewayCustomDomainReadResult = {};

export type AiGatewayCustomDomainSchema = {
  Key: AiGatewayCustomDomainKey;
  CreateParams: AiGatewayCustomDomainCreateParams;
  UpdateParams: AiGatewayCustomDomainUpdateParams;
  ReadResult: AiGatewayCustomDomainReadResult;
};

const aiGatewayCustomDomain = resource<AiGatewayCustomDomainSchema>({
  type: "cloudflare/ai-gateway/AiGatewayCustomDomain",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const aiGatewayCustomDomainItems = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "Restore CLOUDFLARE_ACCOUNT_ID. This resource cannot move to another account.",
    value: v.string(),
  },
  /**
   * Unique identifier of the AI Gateway within the account.
   *
   * Constraint: 1 to 64 characters, matching ^[a-z0-9_]+(?:-[a-z0-9_]+)*$
   */
  GatewayId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * Custom hostname that you own, such as `ai.example.com`.
   *
   * Constraint: 1 to 253 characters, matching ^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$
   */
  Hostname: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        new RegExp(
          "^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$",
        ),
      ),
    ),
  },
  /**
   * The content of the hostname's CNAME record. Only create returns it, and
   * deploy records only a key from a create, so it is part of the key.
   */
  CnameTarget: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  MinTLS: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.minTLS),
  },
  /**
   * ID of the Cloudflare zone that contains the custom hostname.
   *
   * Constraint: matching ^[0-9a-f]{32}$
   */
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const;

const createRequest = (
  params: AiGatewayCustomDomainCreateParams,
): CreateCustomDomainInput => ({
  account_id: params.AccountId,
  gateway_id: params.GatewayId,
  domain: params.Hostname,
  minTLS: params.MinTLS,
  zone_id: params.ZoneId,
});

const keyRequest = (key: Omit<AiGatewayCustomDomainKey, "CnameTarget">) => ({
  account_id: key.AccountId,
  gateway_id: key.GatewayId,
  hostname: key.Hostname,
});

/**
 * Attaches a hostname in a Cloudflare zone to an AI Gateway. Create doesn't
 * wait until the domain is active, because that needs a CNAME record with the
 * `CnameTarget` that create returns.
 *
 * Follows the blueprint `cloudflare/ai-gateway/custom-domain` at version 1.0.0.
 */
export const AiGatewayCustomDomain = aiGatewayCustomDomain
  .defineSchema(aiGatewayCustomDomainItems)
  .defineOperations({
    create: async (params) => {
      try {
        await aiGateway.getCustomDomain(keyRequest(params));
        throw new Error(
          `The AI Gateway ${params.GatewayId} already has the custom domain ${params.Hostname}, and deploy doesn't take it over. If an interrupted deploy added it, remove the domain in Cloudflare and deploy again.`,
        );
      } catch (error) {
        const known = matchError(error, aiGateway.getCustomDomain);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      try {
        const output = await aiGateway.createCustomDomain(
          createRequest(params),
        );
        return { CnameTarget: output.cname_target };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      try {
        await aiGateway.getCustomDomain(keyRequest(key));
      } catch (error) {
        const known = matchError(error, aiGateway.getCustomDomain);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "AiGatewayCustomDomain was not found",
          );
        }
        throw mapToStandardError(error, { known });
      }
      return key;
    },

    delete: async (key) => {
      try {
        await aiGateway.deleteCustomDomain(keyRequest(key));
      } catch (error) {
        const known = matchError(error, aiGateway.deleteCustomDomain);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),
  });

export type AiGatewayCustomDomainInstance = InstanceType<
  typeof AiGatewayCustomDomain
>;
