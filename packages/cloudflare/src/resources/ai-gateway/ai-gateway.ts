// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateGatewayInput,
  UpdateGatewayInput,
  GetGatewayOutput,
} from "@notation/blueprints-cloudflare/ai-gateway";
import { values } from "@notation/blueprints-cloudflare/ai-gateway/gateway";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { aiGateway } from "src/api/ai-gateway";

export type AiGatewayKey = {
  AccountId: string;
  GatewayId: string;
};

export type AiGatewayCreateParams = {
  AccountId: string;
  GatewayId: string;
  Authentication?: boolean;
  ByokOnly?: boolean;
  CacheInvalidateOnUpdate: boolean;
  CacheTtl: number;
  CollectLogs: boolean;
  Dlp?: v.InferOutput<(typeof aiGatewayItems)["Dlp"]["value"]>;
  Guardrails?: v.InferOutput<(typeof aiGatewayItems)["Guardrails"]["value"]>;
  LogClassification?: boolean;
  LogManagement?: number;
  LogManagementStrategy?: (typeof values)["log_management_strategy"][number];
  Logpush?: boolean;
  LogpushPublicKey?: string;
  MultiproviderEnabled?: boolean;
  Otel?: v.InferOutput<(typeof aiGatewayItems)["Otel"]["value"]>;
  RateLimitingInterval: number;
  RateLimitingLimit: number;
  RateLimitingTechnique?: (typeof values)["rate_limiting_technique"][number];
  RetryBackoff?: (typeof values)["retry_backoff"][number];
  RetryDelay?: number;
  RetryMaxAttempts?: number;
  SpendLimits?: v.InferOutput<(typeof aiGatewayItems)["SpendLimits"]["value"]>;
  StoreId?: string;
  WorkersAiBillingMode?: (typeof values)["workers_ai_billing_mode"][number];
  Zdr?: boolean;
};

export type AiGatewayUpdateParams = {
  Authentication?: boolean;
  ByokOnly?: boolean;
  CacheInvalidateOnUpdate: boolean;
  CacheTtl: number;
  CollectLogs: boolean;
  Dlp?: v.InferOutput<(typeof aiGatewayItems)["Dlp"]["value"]>;
  Guardrails?: v.InferOutput<(typeof aiGatewayItems)["Guardrails"]["value"]>;
  LogClassification?: boolean;
  LogManagement?: number;
  LogManagementStrategy?: (typeof values)["log_management_strategy"][number];
  Logpush?: boolean;
  LogpushPublicKey?: string;
  MultiproviderEnabled?: boolean;
  Otel?: v.InferOutput<(typeof aiGatewayItems)["Otel"]["value"]>;
  RateLimitingInterval: number;
  RateLimitingLimit: number;
  RateLimitingTechnique?: (typeof values)["rate_limiting_technique"][number];
  RetryBackoff?: (typeof values)["retry_backoff"][number];
  RetryDelay?: number;
  RetryMaxAttempts?: number;
  SpendLimits?: v.InferOutput<(typeof aiGatewayItems)["SpendLimits"]["value"]>;
  StoreId?: string;
  WorkersAiBillingMode?: (typeof values)["workers_ai_billing_mode"][number];
  Zdr?: boolean;
};

export type AiGatewayReadResult = {};

export type AiGatewaySchema = {
  Key: AiGatewayKey;
  CreateParams: AiGatewayCreateParams;
  UpdateParams: AiGatewayUpdateParams;
  ReadResult: AiGatewayReadResult;
};

const gateway = resource<AiGatewaySchema>({
  type: "cloudflare/ai-gateway/AiGateway",
  provider: "@notation/cloudflare/resources",
  deletes: "logs",
  requireCreateResult: true,
});

const aiGatewayItems = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A gateway can't move to another account. Replacing it would delete its logs. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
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
    primaryKey: true,
    rejectReplace: () =>
      "A gateway can't change its ID. Replacing it would delete its logs. Restore GatewayId, or declare a second gateway.",
    value: v.pipe(
      v.string(),
      v.regex(/^(?=.{1,64}$)[a-z0-9_]+(?:-[a-z0-9_]+)*$/),
    ),
  },
  /** Require authentication for gateway access. */
  Authentication: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** Requires customer-provided provider credentials and prevents fallback to Unified Billing. */
  ByokOnly: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  CacheInvalidateOnUpdate: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** Constraint: at least 0 */
  CacheTtl: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer()),
  },
  CollectLogs: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  Dlp: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      action: v.optional(v.picklist(values["dlp.action"])),
      enabled: v.boolean(),
      profiles: v.optional(v.array(v.string())),
      policies: v.optional(
        v.array(
          v.object({
            action: v.picklist(values["dlp.policies[].action"]),
            check: v.array(v.picklist(values["dlp.policies[].check"])),
            enabled: v.boolean(),
            id: v.string(),
            profiles: v.array(v.string()),
          }),
        ),
      ),
    }),
  },
  Guardrails: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      prompt: v.object({
        P1: v.optional(v.picklist(values["guardrails.prompt.P1"])),
        S1: v.optional(v.picklist(values["guardrails.prompt.S1"])),
        S10: v.optional(v.picklist(values["guardrails.prompt.S10"])),
        S11: v.optional(v.picklist(values["guardrails.prompt.S11"])),
        S12: v.optional(v.picklist(values["guardrails.prompt.S12"])),
        S13: v.optional(v.picklist(values["guardrails.prompt.S13"])),
        S14: v.optional(v.picklist(values["guardrails.prompt.S14"])),
        S2: v.optional(v.picklist(values["guardrails.prompt.S2"])),
        S3: v.optional(v.picklist(values["guardrails.prompt.S3"])),
        S4: v.optional(v.picklist(values["guardrails.prompt.S4"])),
        S5: v.optional(v.picklist(values["guardrails.prompt.S5"])),
        S6: v.optional(v.picklist(values["guardrails.prompt.S6"])),
        S7: v.optional(v.picklist(values["guardrails.prompt.S7"])),
        S8: v.optional(v.picklist(values["guardrails.prompt.S8"])),
        S9: v.optional(v.picklist(values["guardrails.prompt.S9"])),
      }),
      response: v.object({
        P1: v.optional(v.picklist(values["guardrails.response.P1"])),
        S1: v.optional(v.picklist(values["guardrails.response.S1"])),
        S10: v.optional(v.picklist(values["guardrails.response.S10"])),
        S11: v.optional(v.picklist(values["guardrails.response.S11"])),
        S12: v.optional(v.picklist(values["guardrails.response.S12"])),
        S13: v.optional(v.picklist(values["guardrails.response.S13"])),
        S14: v.optional(v.picklist(values["guardrails.response.S14"])),
        S2: v.optional(v.picklist(values["guardrails.response.S2"])),
        S3: v.optional(v.picklist(values["guardrails.response.S3"])),
        S4: v.optional(v.picklist(values["guardrails.response.S4"])),
        S5: v.optional(v.picklist(values["guardrails.response.S5"])),
        S6: v.optional(v.picklist(values["guardrails.response.S6"])),
        S7: v.optional(v.picklist(values["guardrails.response.S7"])),
        S8: v.optional(v.picklist(values["guardrails.response.S8"])),
        S9: v.optional(v.picklist(values["guardrails.response.S9"])),
      }),
    }),
  },
  LogClassification: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The most logs that the gateway keeps, from 10000 to 10000000. */
  LogManagement: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  LogManagementStrategy: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.log_management_strategy),
  },
  Logpush: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Constraint: 16 to 1024 characters */
  LogpushPublicKey: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Lets requests to a model use every provider that serves it. */
  MultiproviderEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Constraint: at most 5 entries */
  Otel: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /**
         * Names the Secrets Store secret that holds the collector's Authorization header value: `<id>_otel_<authorization>` on a gateway whose `secret_name_format` is `id`, `cf-aig-<internal_id>-otel-<authorization>` on `internal_id`.
         *
         * Constraint: at most 256 characters
         */
        authorization: v.optional(v.string()),
        content_type: v.optional(v.picklist(values["otel[].content_type"])),
        headers: v.record(v.string(), v.string()),
        /** Constraint: at most 2048 characters */
        url: v.string(),
      }),
    ),
  },
  /** Constraint: at least 0 */
  RateLimitingInterval: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer()),
  },
  /** Constraint: at least 0 */
  RateLimitingLimit: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer()),
  },
  RateLimitingTechnique: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.rate_limiting_technique),
  },
  /** Backoff strategy for retry delays */
  RetryBackoff: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.retry_backoff),
  },
  /**
   * Delay between retry attempts in milliseconds (0-60000)
   *
   * Constraint: 0 to 60000
   */
  RetryDelay: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * Maximum number of retry attempts for failed requests (1-5)
   *
   * Constraint: 1 to 5
   */
  RetryMaxAttempts: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  SpendLimits: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      enabled: v.optional(v.boolean()),
      /** Constraint: at most 20 entries */
      rules: v.optional(
        v.array(
          v.object({
            enabled: v.optional(v.boolean()),
            /** Constraint: at least 1 characters, matching ^[a-zA-Z0-9_-]+$ */
            id: v.optional(v.string()),
            /** Constraint: at least 0 */
            limit: v.number(),
            limitType: v.picklist(values["spend_limits.rules[].limitType"]),
            metadata: v.optional(
              v.record(
                v.string(),
                v.object({
                  mode: v.picklist(
                    values["spend_limits.rules[].metadata[].mode"],
                  ),
                  values: v.optional(v.array(v.string())),
                }),
              ),
            ),
            model: v.optional(
              v.object({
                mode: v.picklist(values["spend_limits.rules[].model.mode"]),
                values: v.array(v.string()),
              }),
            ),
            provider: v.optional(
              v.object({
                mode: v.picklist(values["spend_limits.rules[].provider.mode"]),
                values: v.array(v.string()),
              }),
            ),
            technique: v.optional(
              v.picklist(values["spend_limits.rules[].technique"]),
            ),
            /** Constraint: at least 0 */
            window: v.pipe(v.number(), v.integer()),
          }),
        ),
      ),
    }),
  },
  /** Secrets Store used by this gateway. */
  StoreId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * Controls how Workers AI inference calls routed through this gateway are billed. 'postpaid' bills the account directly through Workers AI; 'unified' deducts credits via AI Gateway using neuron-based pricing and delegates billing to AI Gateway.
   *
   * Default: `postpaid`.
   */
  WorkersAiBillingMode: {
    propertyType: "param",
    presence: "optional",
    default: "postpaid",
    value: v.picklist(values.workers_ai_billing_mode),
  },
  Zdr: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const;

const createRequest = (params: AiGatewayCreateParams): CreateGatewayInput => ({
  account_id: params.AccountId,
  authentication: params.Authentication,
  byok_only: params.ByokOnly,
  cache_invalidate_on_update: params.CacheInvalidateOnUpdate,
  cache_ttl: params.CacheTtl,
  collect_logs: params.CollectLogs,
  dlp: params.Dlp,
  guardrails: params.Guardrails,
  id: params.GatewayId,
  log_classification: params.LogClassification,
  log_management: params.LogManagement,
  log_management_strategy: params.LogManagementStrategy,
  logpush: params.Logpush,
  logpush_public_key: params.LogpushPublicKey,
  multiprovider_enabled: params.MultiproviderEnabled,
  otel: params.Otel,
  rate_limiting_interval: params.RateLimitingInterval,
  rate_limiting_limit: params.RateLimitingLimit,
  rate_limiting_technique: params.RateLimitingTechnique,
  retry_backoff: params.RetryBackoff,
  retry_delay: params.RetryDelay,
  retry_max_attempts: params.RetryMaxAttempts,
  spend_limits: params.SpendLimits,
  store_id: params.StoreId,
  workers_ai_billing_mode: params.WorkersAiBillingMode,
  zdr: params.Zdr,
});

/**
 * The request of an update. The blueprint doesn't say whether a PUT keeps or
 * clears a setting that it leaves out, so the request repeats the live value
 * of each setting that the config leaves out.
 */
const updateRequest = (
  key: AiGatewayKey,
  params: AiGatewayUpdateParams,
  live: GetGatewayOutput,
): UpdateGatewayInput => {
  const { GatewayId, AccountId, ...kept } = { ...key, ...readParams(live) };
  const wanted = Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined),
  );
  return createRequest({
    ...kept,
    Authentication: true,
    WorkersAiBillingMode: "postpaid",
    ...wanted,
    AccountId,
    GatewayId,
  });
};

/**
 * Refuses an update that could lose something that the config doesn't show.
 */
function checkUpdate(params: AiGatewayUpdateParams, live: GetGatewayOutput) {
  if (live.stripe) {
    throw new Error(
      `The AI Gateway ${live.id} reports usage to Stripe, which notation doesn't manage. An update could remove that setting, so deploy doesn't change the gateway. Remove the Stripe setting, or change the gateway in the Cloudflare dashboard to match your code.`,
    );
  }
  const risk = logRisk(params, live);
  if (risk) {
    throw new Error(
      `This change could delete logs of the AI Gateway ${live.id}, because it ${risk}. Export the logs that you need, make the change in the Cloudflare dashboard, then deploy again.`,
    );
  }
}

/**
 * Says how an update could delete stored logs. A setting that the read leaves
 * unset has an unknown value, so it counts as a risk too.
 */
function logRisk(params: AiGatewayUpdateParams, live: GetGatewayOutput) {
  const limit = params.LogManagement;
  if (limit !== undefined) {
    if (live.log_management == null) {
      return `sets LogManagement to ${limit}, and the current limit is unknown`;
    }
    if (limit < live.log_management) {
      return `lowers LogManagement from ${live.log_management} to ${limit}`;
    }
  }
  if (
    params.LogManagementStrategy === "DELETE_OLDEST" &&
    live.log_management_strategy !== "DELETE_OLDEST"
  ) {
    return live.log_management_strategy == null
      ? "sets LogManagementStrategy to DELETE_OLDEST, and the current strategy is unknown"
      : "changes LogManagementStrategy to DELETE_OLDEST";
  }
}

const keyRequest = (key: AiGatewayKey) => ({
  account_id: key.AccountId,
  id: key.GatewayId,
});

// Cloudflare returns null for a setting that was never set, and an empty
// `store_id`. The read leaves these out.
const readParams = (output: NonNullable<GetGatewayOutput>) => ({
  Authentication: output.authentication ?? undefined,
  ByokOnly: output.byok_only ?? undefined,
  CacheInvalidateOnUpdate: output.cache_invalidate_on_update,
  CacheTtl: output.cache_ttl,
  CollectLogs: output.collect_logs,
  Dlp: output.dlp ?? undefined,
  Guardrails: output.guardrails ?? undefined,
  LogClassification: output.log_classification ?? undefined,
  LogManagement: output.log_management ?? undefined,
  LogManagementStrategy: output.log_management_strategy ?? undefined,
  Logpush: output.logpush ?? undefined,
  LogpushPublicKey: output.logpush_public_key ?? undefined,
  MultiproviderEnabled: output.multiprovider_enabled ?? undefined,
  Otel: output.otel ?? undefined,
  RateLimitingInterval: output.rate_limiting_interval,
  RateLimitingLimit: output.rate_limiting_limit,
  RateLimitingTechnique: output.rate_limiting_technique ?? undefined,
  RetryBackoff: output.retry_backoff ?? undefined,
  RetryDelay: output.retry_delay ?? undefined,
  RetryMaxAttempts: output.retry_max_attempts ?? undefined,
  SpendLimits: output.spend_limits ?? undefined,
  StoreId: output.store_id || undefined,
  WorkersAiBillingMode: output.workers_ai_billing_mode ?? undefined,
  Zdr: output.zdr ?? undefined,
});

/**
 * Configures authentication, caching, rate limiting, logging, observability,
 * and request handling for an AI Gateway.
 *
 * Leaves out Stripe usage reports, because the blueprint doesn't say whether
 * `stripe.authorization` is a secret.
 *
 * Follows the blueprint `cloudflare/ai-gateway/gateway` at version 1.0.0.
 */
export const AiGateway = gateway.defineSchema(aiGatewayItems).defineOperations({
  create: async (params) => {
    try {
      await aiGateway.getGateway(keyRequest(params));
      throw new Error(
        `The Cloudflare account already has an AI Gateway ${params.GatewayId}, and deploy doesn't take it over. Choose another GatewayId, or delete the gateway if you don't need it or its logs.`,
      );
    } catch (error) {
      const known = matchError(error, aiGateway.getGateway);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    try {
      await aiGateway.createGateway(createRequest(params));
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key) => {
    let output: GetGatewayOutput | undefined;
    try {
      output = await aiGateway.getGateway(keyRequest(key));
    } catch (error) {
      const known = matchError(error, aiGateway.getGateway);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    if (!output) {
      throw new ResourceNotFoundError("AiGateway was not found");
    }
    return { ...key, ...readParams(output) };
  },

  update: async (key, _patch, params) => {
    try {
      const live = await aiGateway.getGateway(keyRequest(key));
      checkUpdate(params, live);
      await aiGateway.updateGateway(updateRequest(key, params, live));
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await aiGateway.deleteGateway(keyRequest(key));
    } catch (error) {
      const known = matchError(error, aiGateway.deleteGateway);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this AI Gateway would delete it and its logs. Requests to it would fail until the new gateway exists."
      : undefined,
});

export type AiGatewayInstance = InstanceType<typeof AiGateway>;
