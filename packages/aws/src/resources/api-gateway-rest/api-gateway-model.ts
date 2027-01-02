// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetModelOutput } from "@notation/blueprints-aws-api-gateway";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  fieldOperations,
  fixedParam,
  inApiQueue,
  observe,
  observedJson,
  optionalText,
  parentId,
  PROVIDER,
  readLive,
  refuseExisting,
  refuseRemoval,
  remove,
  sendPatch,
  type Field,
} from "./shared";

const NAME = "APIGatewayModel";

const items = {
  RestApiId: parentId,
  ModelName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(/^[A-Za-z0-9]+$/, "Expected only letters and digits"),
    ),
  },
  /** The media type of the payload, such as `application/json`. */
  ContentType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam(
      "ContentType of a model",
      "Declare another model with its own ID and ModelName, and use that one in your methods.",
    ),
  },
  Description: optionalText,
  /** The JSON Schema (draft 4) of the payload, as text. */
  Schema: optionalText,
  ModelId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

const FIELDS: Record<string, Field> = {
  Description: { path: "/description" },
  Schema: { path: "/schema" },
};

/**
 * Untested. Replacement is disabled. The JSON Schema of a request or response.
 * Deploy reads the model before it creates it, and refuses one that exists. A
 * new API can already have the models `Empty` and `Error`.
 *
 * Follows the blueprint `aws/api-gateway/model` at version 1.0.0.
 */
export const APIGatewayModel = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayModel",
  provider: PROVIDER,
  deletes: false,
  requireCreateResult: true,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: (params) =>
      inApiQueue(params.RestApiId, async () => {
        const client = apiGatewayClient();
        await refuseExisting(NAME, () => client.getModel(request(params)));
        await create(() =>
          client.createModel({
            restApiId: params.RestApiId,
            name: params.ModelName,
            contentType: params.ContentType,
            description: params.Description,
            schema: params.Schema,
          }),
        );
      }),

    read: async (key, _context, params) => {
      const live = await readModel(key);
      return {
        ...key,
        ...observe(params, settingsOf(live, params?.Schema)),
        ModelId: live.id,
      };
    },

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = settingsOf(await readModel(key), params.Schema);
        await sendPatch(fieldOperations(FIELDS, patch, params, live), (input) =>
          apiGatewayClient().updateModel({ ...request(key), ...input }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteModel(request(key))),
      ),

    rejectChange: (previous, desired) =>
      refuseRemoval(previous, desired, Object.keys(FIELDS)),
  });

export type APIGatewayModelInstance = InstanceType<typeof APIGatewayModel>;

type Key = { RestApiId: string; ModelName: string };

const request = ({ RestApiId, ModelName }: Key) => ({
  restApiId: RestApiId,
  modelName: ModelName,
});

const readModel = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getModel(request(key)));

const settingsOf = (live: GetModelOutput, schema: string | undefined) => ({
  ContentType: live.contentType,
  Description: live.description,
  Schema: observedJson(live.schema, schema),
});
