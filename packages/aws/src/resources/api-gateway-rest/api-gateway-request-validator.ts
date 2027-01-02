// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetRequestValidatorOutput } from "@notation/blueprints-aws-api-gateway";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  createWithId,
  fieldOperations,
  inApiQueue,
  observe,
  optionalText,
  ownId,
  parentId,
  PROVIDER,
  readLive,
  refuseRemoval,
  remove,
  sendPatch,
  type Field,
} from "./shared";

const NAME = "APIGatewayRequestValidator";

const flag = {
  propertyType: "param",
  presence: "required",
  value: v.boolean(),
} as const;

const items = {
  RestApiId: parentId,
  RequestValidatorId: ownId,
  RequestValidatorName: optionalText,
  /** Checks the body against the model of the method for its content type. */
  ValidateRequestBody: flag,
  /** Checks that the required parameters are there, but not their form. */
  ValidateRequestParameters: flag,
} as const;

const FIELDS: Record<string, Field> = {
  RequestValidatorName: { path: "/name" },
  ValidateRequestBody: { path: "/validateRequestBody" },
  ValidateRequestParameters: { path: "/validateRequestParameters" },
};

/**
 * Untested. Replacement is disabled. What API Gateway checks in a request
 * before it calls the backend. Create always makes another validator.
 *
 * Follows the blueprint `aws/api-gateway/request-validator` at version 1.0.0.
 */
export const APIGatewayRequestValidator = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayRequestValidator",
  provider: PROVIDER,
  deletes: false,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: (params) =>
      inApiQueue(params.RestApiId, async () => ({
        RequestValidatorId: await createWithId(NAME, () =>
          apiGatewayClient().createRequestValidator({
            restApiId: params.RestApiId,
            name: params.RequestValidatorName,
            validateRequestBody: params.ValidateRequestBody,
            validateRequestParameters: params.ValidateRequestParameters,
          }),
        ),
      })),

    read: async (key, _context, params) => ({
      ...key,
      ...observe(params, settingsOf(await readValidator(key))),
    }),

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = settingsOf(await readValidator(key));
        await sendPatch(fieldOperations(FIELDS, patch, params, live), (input) =>
          apiGatewayClient().updateRequestValidator({
            ...request(key),
            ...input,
          }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteRequestValidator(request(key))),
      ),

    rejectChange: (previous, desired) =>
      refuseRemoval(previous, desired, ["RequestValidatorName"]),
  });

export type APIGatewayRequestValidatorInstance = InstanceType<
  typeof APIGatewayRequestValidator
>;

type Key = { RestApiId: string; RequestValidatorId: string };

const request = ({ RestApiId, RequestValidatorId }: Key) => ({
  restApiId: RestApiId,
  requestValidatorId: RequestValidatorId,
});

const readValidator = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getRequestValidator(request(key)));

const settingsOf = (live: GetRequestValidatorOutput) => ({
  RequestValidatorName: live.name,
  ValidateRequestBody: live.validateRequestBody,
  ValidateRequestParameters: live.validateRequestParameters,
});
