// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { GetGatewayResponseOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  fieldOperations,
  findLive,
  inApiQueue,
  mapFieldOperations,
  observe,
  parentId,
  PLAIN_ONLY,
  PROVIDER,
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
    () => import("@notation/blueprints-aws-api-gateway/gateway-response"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayGatewayResponse";

const items = {
  RestApiId: parentId,
  /** The kind of error that gets this response, such as `UNAUTHORIZED`. */
  ResponseType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.picklist(values.responseType),
  },
  /**
   * The status for the caller. For `DEFAULT_4XX` and `DEFAULT_5XX`, it also
   * changes the status of each error that has no response of its own.
   */
  StatusCode: {
    propertyType: "param",
    presence: "optional",
    value: statusCode,
  },
  /**
   * The value of each header, such as
   * `{ "gatewayresponse.header.Access-Control-Allow-Origin": "'*'" }`.
   */
  ResponseParameters: textMap,
  /** The template that makes the body, for each content type. */
  ResponseTemplates: textMap,
} as const;

const FIELDS: Record<string, Field> = { StatusCode: { path: "/statusCode" } };
const MAPS = {
  ResponseParameters: "/responseParameters",
  ResponseTemplates: "/responseTemplates",
};

/**
 * Untested. Replacement is disabled. A response of your own for an error that
 * API Gateway reports itself. Delete brings back the default of AWS. Deploy
 * refuses a type that already has a custom response. If someone else sets one
 * between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/api-gateway/gateway-response` at version 1.0.0.
 */
export const APIGatewayGatewayResponse = refuseCredentials(
  resource<SchemaOf<typeof items>>({
    type: "aws/apiGatewayRest/APIGatewayGatewayResponse",
    provider: PROVIDER,
    deletes: false,
    requireCreateResult: true,
    untested: true,
  })
    .defineSchema(items)
    .defineOperations({
      create: (params) =>
        inApiQueue(params.RestApiId, async () => {
          await refuseExisting(NAME, () => readCustom(params));
          await create(() =>
            apiGatewayClient().putGatewayResponse({
              ...request(params),
              statusCode: params.StatusCode,
              responseParameters: params.ResponseParameters,
              responseTemplates: params.ResponseTemplates,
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
          await sendPatch(
            [
              ...fieldOperations(FIELDS, patch, params, settings),
              ...mapFieldOperations(MAPS, patch, params, settings),
            ],
            (input) =>
              apiGatewayClient().updateGatewayResponse({
                ...request(key),
                ...input,
              }),
          );
        }),

      delete: (key) =>
        inApiQueue(key.RestApiId, async () => {
          // AWS can refuse to delete a default response.
          if (!(await findLive(() => readCustom(key)))) return;
          await remove(() =>
            apiGatewayClient().deleteGatewayResponse(request(key)),
          );
        }),

      rejectChange: (previous, desired) =>
        refuseRemoval(previous, desired, Object.keys(FIELDS)),
    }),
  { reason: `${PLAIN_ONLY} It also sends the value to every caller.` },
);

export type APIGatewayGatewayResponseInstance = InstanceType<
  typeof APIGatewayGatewayResponse
>;

type ResponseType = (typeof values)["responseType"][number];
type Key = { RestApiId: string; ResponseType: ResponseType };

const request = ({ RestApiId, ResponseType }: Key) => ({
  restApiId: RestApiId,
  responseType: ResponseType,
});

/** Returns the custom response. AWS also returns its default for a type. */
async function readCustom(key: Key) {
  const live = await apiGatewayClient().getGatewayResponse(request(key));
  return live.defaultResponse ? undefined : live;
}

async function readResponse(key: Key): Promise<GetGatewayResponseOutput> {
  const live = await findLive(() => readCustom(key));
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const settingsOf = (live: GetGatewayResponseOutput) => ({
  StatusCode: live.statusCode,
  ResponseParameters: live.responseParameters,
  ResponseTemplates: live.responseTemplates,
});
