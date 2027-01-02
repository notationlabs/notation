// Checking level: untested
import { resource } from "@notation/resource";
import type { GetMethodResponseOutput } from "@notation/blueprints-aws-api-gateway";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  flagMap,
  httpMethod,
  inApiQueue,
  mapFieldOperations,
  observe,
  parentId,
  PROVIDER,
  readLive,
  refuseExisting,
  remove,
  sendPatch,
  statusCode,
  textMap,
} from "./shared";

const NAME = "APIGatewayMethodResponse";

const items = {
  RestApiId: parentId,
  ResourceId: parentId,
  HttpMethod: { ...parentId, value: httpMethod },
  StatusCode: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: statusCode,
  },
  /**
   * Whether each header is required, by its name, such as
   * `method.response.header.Location`. An integration response can set only
   * the headers in this map.
   */
  ResponseParameters: flagMap,
  /** The name of the model for each content type of the response. */
  ResponseModels: textMap,
} as const;

const MAPS = {
  ResponseParameters: "/responseParameters",
  ResponseModels: "/responseModels",
};

/**
 * Untested. Replacement is disabled. A status that a method can answer with.
 * Deploy reads the response before it creates it, and refuses one that exists.
 * If someone else creates it between the read and the create, deploy can
 * overwrite it or take it over.
 *
 * Follows the blueprint `aws/api-gateway/method-response` at version 1.0.0.
 */
export const APIGatewayMethodResponse = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayMethodResponse",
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
        await refuseExisting(NAME, () =>
          client.getMethodResponse(request(params)),
        );
        await create(() =>
          client.putMethodResponse({
            ...request(params),
            responseParameters: params.ResponseParameters,
            responseModels: params.ResponseModels,
          }),
        );
      }),

    read: async (key, _context, params) => ({
      ...key,
      ...observe(params, settingsOf(await readResponse(key)), [
        "ResponseParameters",
        "ResponseModels",
      ]),
    }),

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = await readResponse(key);
        const operations = mapFieldOperations(
          MAPS,
          patch,
          params,
          settingsOf(live),
        );
        await sendPatch(operations, (input) =>
          apiGatewayClient().updateMethodResponse({
            ...request(key),
            ...input,
          }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteMethodResponse(request(key))),
      ),
  });

export type APIGatewayMethodResponseInstance = InstanceType<
  typeof APIGatewayMethodResponse
>;

type Key = {
  RestApiId: string;
  ResourceId: string;
  HttpMethod: string;
  StatusCode: string;
};

const request = ({ RestApiId, ResourceId, HttpMethod, StatusCode }: Key) => ({
  restApiId: RestApiId,
  resourceId: ResourceId,
  httpMethod: HttpMethod,
  statusCode: StatusCode,
});

const readResponse = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getMethodResponse(request(key)));

const settingsOf = (live: GetMethodResponseOutput) => ({
  ResponseParameters: live.responseParameters,
  ResponseModels: live.responseModels,
});
