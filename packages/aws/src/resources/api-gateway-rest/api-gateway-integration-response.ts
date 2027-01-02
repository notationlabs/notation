// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetIntegrationResponseOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  fieldOperations,
  httpMethod,
  inApiQueue,
  mapFieldOperations,
  observe,
  optionalText,
  parentId,
  PLAIN_ONLY,
  PROVIDER,
  readLive,
  refuseExisting,
  refuseRemoval,
  remove,
  sendPatch,
  statusCode,
  textMap,
  type Field,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/integration-response"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayIntegrationResponse";

const items = {
  RestApiId: parentId,
  ResourceId: parentId,
  HttpMethod: { ...parentId, value: httpMethod },
  /** The status of the method response that the caller gets. */
  StatusCode: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: statusCode,
  },
  /**
   * A regular expression for the answers of the backend that this is for. It
   * is compared with the error of a Lambda function, or the status of another
   * backend.
   */
  SelectionPattern: optionalText,
  /**
   * The value of each header for the caller, such as
   * `{ "method.response.header.Location": "integration.response.header.Location" }`.
   */
  ResponseParameters: textMap,
  /** The template that makes the response body, for each content type. */
  ResponseTemplates: textMap,
  ContentHandling: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.contentHandling),
  },
} as const;

const FIELDS: Record<string, Field> = {
  SelectionPattern: { path: "/selectionPattern" },
  ContentHandling: { path: "/contentHandling" },
};
const MAPS = {
  ResponseParameters: "/responseParameters",
  ResponseTemplates: "/responseTemplates",
};

/**
 * Untested. Replacement is disabled. How an answer of the backend becomes one
 * of the method's responses. Deploy reads it before it creates it, and refuses
 * one that exists. If someone else creates it between the read and the create,
 * deploy can overwrite it or take it over.
 *
 * Follows the blueprint `aws/api-gateway/integration-response` at version 1.0.0.
 */
export const APIGatewayIntegrationResponse = refuseCredentials(
  resource<SchemaOf<typeof items>>({
    type: "aws/apiGatewayRest/APIGatewayIntegrationResponse",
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
            client.getIntegrationResponse(request(params)),
          );
          await create(() =>
            client.putIntegrationResponse({
              ...request(params),
              selectionPattern: params.SelectionPattern,
              responseParameters: params.ResponseParameters,
              responseTemplates: params.ResponseTemplates,
              contentHandling: params.ContentHandling,
            }),
          );
        }),

      read: async (key, _context, params) => ({
        ...key,
        ...observe(params, settingsOf(await readResponse(key)), [
          "ResponseParameters",
          "ResponseTemplates",
        ]),
      }),

      update: (key, patch, params) =>
        inApiQueue(key.RestApiId, async () => {
          const settings = settingsOf(await readResponse(key));
          const operations = [
            ...fieldOperations(FIELDS, patch, params, settings),
            ...mapFieldOperations(MAPS, patch, params, settings),
          ];
          await sendPatch(operations, (input) =>
            apiGatewayClient().updateIntegrationResponse({
              ...request(key),
              ...input,
            }),
          );
        }),

      delete: (key) =>
        inApiQueue(key.RestApiId, () =>
          remove(() =>
            apiGatewayClient().deleteIntegrationResponse(request(key)),
          ),
        ),

      rejectChange: (previous, desired) =>
        refuseRemoval(previous, desired, Object.keys(FIELDS)),
    }),
  { reason: `${PLAIN_ONLY} It also sends the value to every caller.` },
);

export type APIGatewayIntegrationResponseInstance = InstanceType<
  typeof APIGatewayIntegrationResponse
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
  readLive(NAME, () => apiGatewayClient().getIntegrationResponse(request(key)));

const settingsOf = (live: GetIntegrationResponseOutput) => ({
  SelectionPattern: live.selectionPattern,
  ResponseParameters: live.responseParameters,
  ResponseTemplates: live.responseTemplates,
  ContentHandling: live.contentHandling,
});
