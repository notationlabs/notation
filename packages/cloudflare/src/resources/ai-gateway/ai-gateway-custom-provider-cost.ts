// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateCustomProviderCostInput,
  UpdateCustomProviderCostInput,
  GetCustomProviderCostOutput,
} from "@notation/blueprints-cloudflare/ai-gateway";
import { values } from "@notation/blueprints-cloudflare/ai-gateway/custom-provider-cost";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { aiGateway } from "src/api/ai-gateway";

export type AiGatewayCustomProviderCostKey = {
  AccountId: string;
  CustomProviderCostId: string;
};

export type AiGatewayCustomProviderCostCreateParams = {
  AccountId: string;
  CustomProviderId: string;
  CostType?: string;
  Enable: boolean;
  Model: string;
  ModelRule?: (typeof values)["model_rule"][number];
  TokenPricing: v.InferOutput<
    (typeof aiGatewayCustomProviderCostItems)["TokenPricing"]["value"]
  >;
};

export type AiGatewayCustomProviderCostUpdateParams = {
  CostType?: string;
  Enable: boolean;
  Model: string;
  ModelRule?: (typeof values)["model_rule"][number];
  TokenPricing: v.InferOutput<
    (typeof aiGatewayCustomProviderCostItems)["TokenPricing"]["value"]
  >;
};

export type AiGatewayCustomProviderCostReadResult = {};

export type AiGatewayCustomProviderCostSchema = {
  Key: AiGatewayCustomProviderCostKey;
  CreateParams: AiGatewayCustomProviderCostCreateParams;
  UpdateParams: AiGatewayCustomProviderCostUpdateParams;
  ReadResult: AiGatewayCustomProviderCostReadResult;
};

const aiGatewayCustomProviderCost = resource<AiGatewayCustomProviderCostSchema>(
  {
    type: "cloudflare/ai-gateway/AiGatewayCustomProviderCost",
    provider: "@notation/cloudflare/resources",
    deletes: false,
  },
);

const aiGatewayCustomProviderCostItems = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "Restore CLOUDFLARE_ACCOUNT_ID. This resource cannot move to another account.",
    value: v.string(),
  },
  CustomProviderCostId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** ID of the custom provider that the pricing rule applies to. */
  CustomProviderId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Default: `tokens`. */
  CostType: {
    propertyType: "param",
    presence: "optional",
    default: "tokens",
    value: v.string(),
  },
  Enable: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  Model: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** Default: `equals`. */
  ModelRule: {
    propertyType: "param",
    presence: "optional",
    default: "equals",
    value: v.picklist(values.model_rule),
  },
  /**
   * The prices. Cloudflare refuses a create without them, though the blueprint
   * lists them as optional. Reads return them in another form, so deploy can't
   * detect drift in them.
   */
  TokenPricing: {
    propertyType: "param",
    presence: "required",
    value: v.object({
      input_audio_tokens: v.optional(v.number()),
      input_cache_creation_tokens: v.optional(v.number()),
      input_cached_tokens: v.optional(v.number()),
      input_image_count: v.optional(v.number()),
      input_image_tokens: v.optional(v.number()),
      input_text_tokens: v.optional(v.number()),
      input_tokens: v.optional(v.number()),
      input_video_tokens: v.optional(v.number()),
      output_image_count: v.optional(v.number()),
      output_reasoning_tokens: v.optional(v.number()),
      output_tokens: v.optional(v.number()),
      total_tokens: v.optional(v.number()),
    }),
  },
} as const;

const createRequest = (
  params: AiGatewayCustomProviderCostCreateParams,
): CreateCustomProviderCostInput => ({
  account_id: params.AccountId,
  account_provider_id: params.CustomProviderId,
  cost_type: params.CostType,
  enable: params.Enable,
  model: params.Model,
  model_rule: params.ModelRule,
  token_pricing: params.TokenPricing,
});

const updateRequest = (
  key: AiGatewayCustomProviderCostKey,
  params: AiGatewayCustomProviderCostUpdateParams,
): UpdateCustomProviderCostInput => ({
  account_id: key.AccountId,
  id: key.CustomProviderCostId,
  cost_type: params.CostType ?? "tokens",
  enable: params.Enable,
  model: params.Model,
  model_rule: params.ModelRule ?? "equals",
  token_pricing: params.TokenPricing,
});

const keyRequest = (key: AiGatewayCustomProviderCostKey) => ({
  account_id: key.AccountId,
  id: key.CustomProviderCostId,
});

const readParams = (output: NonNullable<GetCustomProviderCostOutput>) => ({
  CostType: output.cost_type,
  Enable: output.enable,
  Model: output.model,
  ModelRule: output.model_rule,
});

/**
 * Sets the prices AI Gateway uses to calculate request costs for matching
 * models from a custom provider.
 *
 * Leaves out `cost_in` and `cost_out`. The blueprint doesn't say how they relate
 * to `token_pricing`, which Cloudflare requires.
 *
 * Follows the blueprint `cloudflare/ai-gateway/custom-provider-cost` at version 1.0.0.
 */
export const AiGatewayCustomProviderCost = aiGatewayCustomProviderCost
  .defineSchema(aiGatewayCustomProviderCostItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await aiGateway.createCustomProviderCost(
          createRequest(params),
        );
        if (output == null || output.id == null || output.id === "") {
          throw new Error(
            "Create did not return CustomProviderCostId. Check the provider before retrying.",
          );
        }
        return { CustomProviderCostId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      let output: GetCustomProviderCostOutput | undefined;
      try {
        output = await aiGateway.getCustomProviderCost(keyRequest(key));
      } catch (error) {
        const known = matchError(error, aiGateway.getCustomProviderCost);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError(
          "AiGatewayCustomProviderCost was not found",
        );
      }
      return { ...key, ...readParams(output) };
    },

    update: async (key, _patch, params) => {
      try {
        await aiGateway.updateCustomProviderCost(updateRequest(key, params));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await aiGateway.deleteCustomProviderCost(keyRequest(key));
      } catch (error) {
        const known = matchError(error, aiGateway.deleteCustomProviderCost);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),
  });

export type AiGatewayCustomProviderCostInstance = InstanceType<
  typeof AiGatewayCustomProviderCost
>;
