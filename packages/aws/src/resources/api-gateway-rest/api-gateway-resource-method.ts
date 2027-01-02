// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetMethodOutput } from "@notation/blueprints-aws-api-gateway";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  fieldOperations,
  flagMap,
  httpMethod,
  inApiQueue,
  listOperations,
  mapFieldOperations,
  observe,
  optionalText,
  parentId,
  PROVIDER,
  readLive,
  refuseExisting,
  refuseRemoval,
  remove,
  sendPatch,
  textMap,
  type Field,
} from "./shared";

const NAME = "APIGatewayResourceMethod";

const items = {
  RestApiId: parentId,
  ResourceId: parentId,
  /** The method of the request, such as `GET`, or `ANY` for all others. */
  HttpMethod: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: httpMethod,
  },
  /** `NONE`, `AWS_IAM`, `CUSTOM` or `COGNITO_USER_POOLS`. */
  AuthorizationType: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The authorizer, for `CUSTOM` and `COGNITO_USER_POOLS`. */
  AuthorizerId: optionalText,
  /** Scopes of which the access token needs at least one. */
  AuthorizationScopes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /** Whether a request needs an API key. */
  ApiKeyRequired: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  OperationName: optionalText,
  /**
   * Whether a request needs each parameter, by its name, such as
   * `method.request.querystring.page`.
   */
  RequestParameters: flagMap,
  /** The name of the model for each content type of a request. */
  RequestModels: textMap,
  RequestValidatorId: optionalText,
} as const;

const FIELDS: Record<string, Field> = {
  AuthorizationType: { path: "/authorizationType" },
  ApiKeyRequired: { path: "/apiKeyRequired", hasDefault: true },
  OperationName: { path: "/operationName" },
  RequestValidatorId: { path: "/requestValidatorId" },
};
const AUTHORIZER: Record<string, Field> = {
  AuthorizerId: { path: "/authorizerId" },
};
const MAPS = {
  RequestParameters: "/requestParameters",
  RequestModels: "/requestModels",
};

/** Whether the method asks an authorizer. Without one, its ID has no effect. */
const asksAuthorizer = (type: unknown) => type !== "NONE" && type !== "AWS_IAM";

/**
 * Untested. Replacement is disabled. An HTTP method of a path, and who can call
 * it. Deploy reads the method before it creates it, and refuses one that
 * exists. If someone else creates it between the read and the create, deploy
 * can overwrite it or take it over.
 *
 * Follows the blueprint `aws/api-gateway/resource-method` at version 1.0.0.
 */
export const APIGatewayResourceMethod = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayResourceMethod",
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
        await refuseExisting(NAME, () => client.getMethod(request(params)));
        await create(() =>
          client.putMethod({
            ...request(params),
            authorizationType: params.AuthorizationType,
            authorizerId: params.AuthorizerId,
            authorizationScopes: params.AuthorizationScopes,
            apiKeyRequired: params.ApiKeyRequired,
            operationName: params.OperationName,
            requestParameters: params.RequestParameters,
            requestModels: params.RequestModels,
            requestValidatorId: params.RequestValidatorId,
          }),
        );
      }),

    read: async (key, _context, params) => ({
      ...key,
      ...observe(params, settingsOf(await readMethod(key)), [
        "RequestParameters",
        "RequestModels",
      ]),
    }),

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = await readMethod(key);
        const settings = settingsOf(live);
        // All of it goes in one call, so that no request gets through between
        // a change of the type and one of the authorizer.
        const operations = [
          ...fieldOperations(FIELDS, patch, params, settings),
          ...mapFieldOperations(MAPS, patch, params, settings),
        ];
        if (params.AuthorizerId || asksAuthorizer(params.AuthorizationType)) {
          operations.push(
            ...fieldOperations(AUTHORIZER, patch, params, settings),
          );
        }
        if ("AuthorizationScopes" in patch) {
          operations.push(
            ...listOperations(
              "/authorizationScopes",
              params.AuthorizationScopes,
              live.authorizationScopes,
            ),
          );
        }
        await sendPatch(operations, (input) =>
          apiGatewayClient().updateMethod({ ...request(key), ...input }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteMethod(request(key))),
      ),

    rejectChange: (previous, desired) =>
      refuseRemoval(previous, desired, [
        ...Object.keys(FIELDS),
        ...(asksAuthorizer(desired?.AuthorizationType) ? ["AuthorizerId"] : []),
      ]),
  });

export type APIGatewayResourceMethodInstance = InstanceType<
  typeof APIGatewayResourceMethod
>;

type Key = { RestApiId: string; ResourceId: string; HttpMethod: string };

const request = ({ RestApiId, ResourceId, HttpMethod }: Key) => ({
  restApiId: RestApiId,
  resourceId: ResourceId,
  httpMethod: HttpMethod,
});

const readMethod = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getMethod(request(key)));

const settingsOf = (live: GetMethodOutput) => ({
  AuthorizationType: live.authorizationType,
  AuthorizerId: live.authorizerId,
  AuthorizationScopes: live.authorizationScopes,
  ApiKeyRequired: live.apiKeyRequired,
  OperationName: live.operationName,
  RequestParameters: live.requestParameters,
  RequestModels: live.requestModels,
  RequestValidatorId: live.requestValidatorId,
});
