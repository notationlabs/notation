// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetApiKeyOutput } from "@notation/blueprints-aws-api-gateway";
import { tagMap, tagsOfMap } from "src/resources/utils/tags";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  arnPart,
  create,
  fieldOperations,
  observe,
  optionalText,
  ownId,
  PROVIDER,
  readLive,
  refusePlainSecret,
  refuseRemoval,
  remove,
  sendPatch,
  setTags,
  tags,
  type Field,
} from "./shared";

const NAME = "APIGatewayApiKey";

const items = {
  /** The ID of the key. It isn't the secret that callers send. */
  ApiKeyId: ownId,
  ApiKeyName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1024)),
  },
  Description: optionalText,
  /** Whether callers can use the key. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The secret that callers send, from 20 to 128 letters and digits. It must be
   * a credential, and it can't change. Without it, API Gateway makes one.
   */
  Value: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.string(),
  },
  /** The ID of a customer in AWS Marketplace. */
  CustomerId: optionalText,
  Tags: tags,
  /** The secret that callers send, for another resource that stores it. */
  KeyValue: { propertyType: "credential", value: v.string() },
} as const;

const FIELDS: Record<string, Field> = {
  ApiKeyName: { path: "/name" },
  Description: { path: "/description" },
  Enabled: { path: "/enabled" },
  CustomerId: { path: "/customerId" },
};

/**
 * Untested. Replacement is disabled. A key that callers send with a request.
 * Another resource takes its secret with `key.credentials.KeyValue`. The state
 * never holds the secret. Create always makes another key.
 *
 * Follows the blueprint `aws/api-gateway/api-key` at version 1.0.0.
 */
export const APIGatewayApiKey = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayApiKey",
  provider: PROVIDER,
  deletes: "key, which every caller that uses it needs",
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: async (params) => {
      if (
        params.Value !== undefined &&
        !/^[A-Za-z0-9]{20,128}$/.test(params.Value)
      ) {
        throw new Error(
          "The Value of an API key must have from 20 to 128 letters and digits, and nothing else.",
        );
      }
      const { id, value } = await create(() =>
        apiGatewayClient().createApiKey({
          name: params.ApiKeyName,
          description: params.Description,
          enabled: params.Enabled,
          value: params.Value,
          customerId: params.CustomerId,
          tags: tagMap(params.Tags),
        }),
      );
      if (!id || !value) {
        throw new Error(
          `API Gateway didn't return the whole new API key${id ? ` ${id}` : ""}. Check your account before you deploy again.`,
        );
      }
      return { ApiKeyId: id, KeyValue: value };
    },

    // This doesn't make another secret. It reads the one of the key.
    rotate: { KeyValue: ({ ApiKeyId }) => readSecret(ApiKeyId) },

    read: async ({ ApiKeyId }, _context, params) => {
      const live = await readKey(ApiKeyId);
      return {
        ApiKeyId,
        ...observe(params, settingsOf(live)),
        Tags: tagsOfMap(live.tags),
      };
    },

    update: async ({ ApiKeyId }, patch, params) => {
      // Deploy gives the value only when it may be another one.
      if (
        params.Value !== undefined &&
        params.Value !== (await readSecret(ApiKeyId))
      ) {
        throw new Error(
          `API Gateway can't change the value of the API key ${ApiKeyId}. Declare another APIGatewayApiKey with its own ID for the new value, move your callers to it, then remove this one.`,
        );
      }
      const live = await readKey(ApiKeyId);
      await sendPatch(
        fieldOperations(FIELDS, patch, params, settingsOf(live)),
        (input) =>
          apiGatewayClient().updateApiKey({ apiKey: ApiKeyId, ...input }),
      );
      if ("Tags" in patch) {
        const id = arnPart("ApiKeyId", ApiKeyId);
        await setTags(`/apikeys/${id}`, live.tags, params.Tags);
      }
    },

    delete: ({ ApiKeyId }) =>
      remove(() => apiGatewayClient().deleteApiKey({ apiKey: ApiKeyId })),

    rejectChange: (previous, desired) =>
      refuseRemoval(previous, desired, Object.keys(FIELDS)),

    deriveParams: ({ config }) => {
      refusePlainSecret(config, "Value");
      return {};
    },
  });

export type APIGatewayApiKeyInstance = InstanceType<typeof APIGatewayApiKey>;

const readKey = (apiKey: string) =>
  readLive(NAME, () =>
    apiGatewayClient().getApiKey({ apiKey, includeValue: false }),
  );

async function readSecret(apiKey: string): Promise<string> {
  const { value } = await readLive(NAME, () =>
    apiGatewayClient().getApiKey({ apiKey, includeValue: true }),
  );
  if (value) return value;
  throw new Error(`API Gateway didn't return the value of the key ${apiKey}.`);
}

const settingsOf = (live: GetApiKeyOutput) => ({
  ApiKeyName: live.name,
  Description: live.description,
  Enabled: live.enabled,
  CustomerId: live.customerId,
});
