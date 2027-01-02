import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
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
import { listInApi } from "./list";
import { Api, type ApiInstance } from "./api";
import { RouteAuth, type AuthInstance } from "./auth";
import { removedKeys, withCleared, withRemovedEntries } from "./changes";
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

/**
 * Whether API Gateway accepts the path of an HTTP API's route key. It gives
 * the pattern of a part in the message of its refusal.
 */
function isRoutePath(path: string): boolean {
  if (path === "/") return true;
  const parts = path.slice(1).split("/");
  const variables = parts.filter((part) => part.startsWith("{"));
  const names = variables.map((part) => part.replace(/[{}+]/g, ""));
  return (
    parts.every((part) => /^(\{[\w.:-]+\+?\}|[a-zA-Z0-9.:_-]+)$/.test(part)) &&
    parts.slice(0, -1).every((part) => !part.endsWith("+}")) &&
    new Set(names).size === names.length
  );
}

/**
 * Returns the route key as an HTTP API stores it, with the method in capitals.
 * A route is always of an HTTP API: its target is a `LambdaIntegration`, whose
 * PayloadFormatVersion "2.0" a WebSocket API refuses.
 */
function storedRouteKey(routeKey: string): string {
  return routeKey.replace(/^[a-z]+(?= \/)/i, (method) => method.toUpperCase());
}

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
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^[!#-.0-[\]-~/]+$/,
            'Expected a scope without spaces, " and \\',
          ),
        ),
      ),
      v.maxLength(10),
      v.check(
        (scopes) => new Set(scopes).size === scopes.length,
        "Expected each scope once",
      ),
    ),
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
  /** `$default`, or a method and a path, such as `GET /pets/{id}`. */
  RouteKey: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?:\$default|[A-Za-z]+ \/.*)$/,
        "Expected $default, or a method and a path, such as GET /pets/{id}",
      ),
      v.check(
        (key) => key === "$default" || isRoutePath(key.slice(key.indexOf("/"))),
        "Expected a path whose parts are letters, digits and . : _ -, or a variable such as {id}, with each variable once and {name+} only as the last part",
      ),
    ),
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
 * Follows the blueprint `aws/apigatewayv2/route` at version 2.3.0.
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
    find: async (params) => {
      const RouteKey = storedRouteKey(params.RouteKey);
      const route = await findOnlyInPages(
        listInApi(apiGatewayV2Client().getRoutes, params.ApiId),
        (item) => item.RouteKey === RouteKey,
        `API Gateway route ${RouteKey} in API ${params.ApiId}`,
        (item) => item.RouteId,
      );
      return { RouteId: route.RouteId };
    },
    read: async (key, _context, params) => {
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
        // The key as config gives it, so that deploy doesn't take the letter
        // case of the method for a change.
        RouteKey:
          params &&
          !isUnknownAfterApply(params.RouteKey) &&
          storedRouteKey(params.RouteKey) === output.RouteKey
            ? params.RouteKey
            : output.RouteKey,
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

// UpdateRoute leaves a field that it isn't given as it is. An empty string
// removes a field that config no longer sets, and an empty list removes the
// scopes. An AuthorizationType or ApiKeyRequired that config no longer sets
// goes back to the value of a new route. `NONE` also removes the authorizer.
function updateRequest(
  key: DeleteRouteInput,
  patch: Partial<CreateRouteInput>,
  params: CreateRouteInput,
  current: GetRouteOutput | undefined,
): UpdateRouteInput {
  const value = withCleared(patch, params);
  const AuthorizationType = value("AuthorizationType", "NONE");
  const losesJwt = "AuthorizationType" in patch && AuthorizationType !== "JWT";
  return {
    ...key,
    ApiKeyRequired: value("ApiKeyRequired", false),
    // Only a JWT has scopes. Otherwise, the scopes that someone else has added
    // stay, because without them the route accepts more tokens.
    AuthorizationScopes: losesJwt
      ? (params.AuthorizationScopes ?? [])
      : value("AuthorizationScopes", []),
    AuthorizationType,
    AuthorizerId: params.AuthorizerId,
    ModelSelectionExpression: value("ModelSelectionExpression", ""),
    OperationName: value("OperationName", ""),
    // A model whose value is `""` is removed.
    RequestModels:
      "RequestModels" in patch
        ? withRemovedEntries(current?.RequestModels, params.RequestModels)
        : params.RequestModels,
    RequestParameters: params.RequestParameters,
    RouteKey: params.RouteKey,
    RouteResponseSelectionExpression: value(
      "RouteResponseSelectionExpression",
      "",
    ),
    Target: value("Target", ""),
  };
}
