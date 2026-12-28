import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateRouteInput,
  DeleteRouteInput,
  GetRouteOutput,
  UpdateRouteInput,
} from "@notation/blueprints-aws-apigatewayv2";
import { values } from "@notation/blueprints-aws-apigatewayv2/route";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findOnlyInPages } from "src/resources/utils/paginate";
import { AwsSchema } from "src/resources/utils/types";
import { Api, type ApiInstance } from "./api";
import { RouteAuth, type AuthInstance } from "./auth";
import { removedKeys, withRemovedEntries } from "./changes";
import {
  LambdaIntegration,
  type LambdaIntegrationInstance,
} from "./lambda-integration";

type RouteSdkSchema = AwsSchema<{
  Key: DeleteRouteInput;
  CreateParams: CreateRouteInput;
  UpdateParams: CreateRouteInput;
  ReadResult: Partial<GetRouteOutput>;
}>;

type RouteDependencies = {
  api: ApiInstance;
  lambdaIntegration: LambdaIntegrationInstance;
  auth?: AuthInstance;
};

const route = resource<RouteSdkSchema>({
  type: "aws/apiGateway/Route",
  provider: "@notation/aws/resources",
  deletes: false,
  // Deleting the API deletes its routes, and AWS refuses to delete an
  // integration or an authorizer that a route uses.
  blocksDeleteOf: [Api.type, LambdaIntegration.type, RouteAuth.type],
});

export const routeSchema = route.defineSchema({
  RouteId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ApiId: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    value: v.string(),
  },
  /** Only a WebSocket API takes `true`. */
  ApiKeyRequired: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  ApiGatewayManaged: {
    propertyType: "computed",
    presence: "optional",
    value: v.boolean(),
  },
  /** Only a route whose AuthorizationType is `JWT` takes scopes. */
  AuthorizationScopes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  AuthorizationType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.AuthorizationType),
  },
  AuthorizerId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Only a WebSocket API takes it. */
  ModelSelectionExpression: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  OperationName: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Only a WebSocket API takes them. */
  RequestModels: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
  },
  RequestParameters: {
    propertyType: "param",
    presence: "optional",
    value: v.record(
      v.string(),
      v.object({ Required: v.optional(v.boolean()) }),
    ),
  },
  RouteKey: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** Only a WebSocket API takes it. */
  RouteResponseSelectionExpression: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  Target: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A route of an API Gateway API, which sends the requests that match its
 * route key to its target. A route key is unique within an API, so a create
 * that finds a route with the key takes it over. Delete succeeds when the
 * route or its API is already gone.
 *
 * Follows the blueprint `aws/apigatewayv2/route` at version 2.0.0.
 */
export const Route = routeSchema
  .defineOperations({
    create: async (params) => {
      let RouteId: string;
      try {
        ({ RouteId } = await apiGatewayV2Client().createRoute(params));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      return { RouteId };
    },
    // A route key is unique within an API, so `find` matches on it.
    find: async (params) => {
      const apiGatewayV2 = apiGatewayV2Client();
      let route;
      try {
        route = await findOnlyInPages(
          (NextToken) =>
            apiGatewayV2.getRoutes({ ApiId: params.ApiId, NextToken }),
          (item) => item.RouteKey === params.RouteKey,
          `API Gateway route ${params.RouteKey} in API ${params.ApiId}`,
          (item) => item.RouteId,
        );
      } catch (error) {
        if (ResourceNotFoundError.is(error)) throw error;
        const known = matchError(error, apiGatewayV2.getRoutes);
        // GetRoutes answers this when the API does not exist, and then the
        // route does not exist either.
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "The API of the API Gateway route was not found",
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      return { RouteId: route.RouteId };
    },
    read: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      let output: GetRouteOutput;
      try {
        output = await apiGatewayV2.getRoute(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.getRoute);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("API Gateway route was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
      return {
        ...key,
        ApiGatewayManaged: output.ApiGatewayManaged,
        ApiKeyRequired: output.ApiKeyRequired,
        AuthorizationScopes: output.AuthorizationScopes,
        AuthorizationType: output.AuthorizationType,
        AuthorizerId: output.AuthorizerId,
        ModelSelectionExpression: output.ModelSelectionExpression,
        OperationName: output.OperationName,
        RequestModels: output.RequestModels,
        RequestParameters: output.RequestParameters,
        RouteKey: output.RouteKey,
        RouteResponseSelectionExpression:
          output.RouteResponseSelectionExpression,
        Target: output.Target,
      };
    },
    update: async (key, patch, params) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        // UpdateRoute changes only the entries that it is given. The route's
        // current entries show what config removed.
        const current =
          "RequestModels" in patch || "RequestParameters" in patch
            ? await apiGatewayV2.getRoute(key)
            : undefined;
        if ("RequestParameters" in patch) {
          for (const RequestParameterKey of removedKeys(
            current?.RequestParameters,
            params.RequestParameters,
          )) {
            await apiGatewayV2.deleteRouteRequestParameter({
              ...key,
              RequestParameterKey,
            });
          }
        }
        await apiGatewayV2.updateRoute(
          updateRequest(key, patch, params, current),
        );
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    delete: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        await apiGatewayV2.deleteRoute(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.deleteRoute);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<RouteDependencies>()
  .deriveParams(({ deps }) => {
    const authConfig = deps.auth
      ? { AuthorizerId: deps.auth.outputRef("AuthorizerId") }
      : {};

    return {
      ApiId: deps.api.outputRef("ApiId"),
      Target: deps.lambdaIntegration
        .outputRef("IntegrationId")
        .map((id) => `integrations/${id}`),
      ...authConfig,
    };
  });

export type RouteInstance = InstanceType<typeof Route>;

type Removable =
  | "ModelSelectionExpression"
  | "OperationName"
  | "RouteResponseSelectionExpression"
  | "Target";

// UpdateRoute leaves a field that it isn't given as it is. An empty string
// removes a field that config no longer sets, and an empty list removes the
// scopes.
function updateRequest(
  key: DeleteRouteInput,
  patch: Partial<CreateRouteInput>,
  params: CreateRouteInput,
  current: GetRouteOutput | undefined,
): UpdateRouteInput {
  const removed = (name: Removable) =>
    name in patch && params[name] === undefined ? "" : params[name];
  return {
    ...key,
    ApiKeyRequired: params.ApiKeyRequired,
    AuthorizationScopes: params.AuthorizationScopes ?? [],
    AuthorizationType: params.AuthorizationType,
    AuthorizerId: params.AuthorizerId,
    ModelSelectionExpression: removed("ModelSelectionExpression"),
    OperationName: removed("OperationName"),
    // A model whose value is `""` is removed.
    RequestModels:
      "RequestModels" in patch
        ? withRemovedEntries(current?.RequestModels, params.RequestModels)
        : params.RequestModels,
    RequestParameters: params.RequestParameters,
    RouteKey: params.RouteKey,
    RouteResponseSelectionExpression: removed(
      "RouteResponseSelectionExpression",
    ),
    Target: removed("Target"),
  };
}
