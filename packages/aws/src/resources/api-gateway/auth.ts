import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateAuthorizerInput,
  DeleteAuthorizerInput,
  GetAuthorizerOutput,
} from "@notation/blueprints-aws-apigatewayv2";
import { AwsSchema } from "src/resources/utils/types";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findOnlyInPages } from "src/resources/utils/paginate";
import { listInApi } from "./list";
import { Api, type ApiInstance } from "./api";

// A JWT authorizer needs an identity source and a JWT configuration.
type AuthorizerParams = Pick<
  CreateAuthorizerInput,
  "ApiId" | "AuthorizerType" | "Name"
> &
  Required<Pick<CreateAuthorizerInput, "IdentitySource" | "JwtConfiguration">>;

type AuthorizerSdkSchema = AwsSchema<{
  Key: DeleteAuthorizerInput;
  CreateParams: AuthorizerParams;
  UpdateParams: AuthorizerParams;
  ReadResult: Partial<GetAuthorizerOutput>;
}>;

type AuthorizerDependencies = {
  api: ApiInstance;
};

const authorizer = resource<AuthorizerSdkSchema>({
  type: "aws/apiGateway/Authorizer",
  provider: "@notation/aws/resources",
  deletes: false,
  // Deleting the API deletes its authorizers, and creating the API again
  // doesn't bring them back.
  blocksDeleteOf: [Api.type],
});

const jwtConfiguration = v.object({
  Audience: v.pipe(
    v.array(v.pipe(v.string(), v.nonEmpty())),
    v.minLength(1),
    v.maxLength(50),
    v.check(
      (audiences) => new Set(audiences).size === audiences.length,
      "Expected each audience once",
    ),
  ),
  Issuer: v.pipe(
    v.string(),
    v.regex(/^https:\/\//i, "Expected an https:// URL"),
  ),
});

const apiSchema = authorizer.defineSchema({
  ApiId: {
    presence: "required",
    propertyType: "param",
    secondaryKey: true,
    value: v.string(),
  },
  AuthorizerId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Unique within the API. AWS refuses a name that another authorizer has. */
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9._-]{1,1024}$/,
        "Expected 1 to 1024 letters, digits and . _ -",
      ),
    ),
  },
  /**
   * AWS refuses a `REQUEST` authorizer without the URI of its function, which
   * this resource doesn't set.
   */
  AuthorizerType: {
    propertyType: "param",
    presence: "required",
    value: v.literal("JWT"),
  },
  /** Where a request has its token. */
  IdentitySource: {
    presence: "required",
    propertyType: "param",
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^\$request\.(?:header|querystring)\../,
            "Expected $request.header.<name> or $request.querystring.<name>",
          ),
        ),
      ),
      v.length(1, "Expected one identity source"),
    ),
  },
  /**
   * The create reads the issuer's `/.well-known/openid-configuration`, and
   * fails when it can't.
   */
  JwtConfiguration: {
    propertyType: "param",
    presence: "required",
    value: jwtConfiguration,
  },
} as const);

/**
 * A JWT authorizer of an API Gateway API, which the API's routes name to
 * authorize their requests. Delete succeeds when the authorizer or its API is
 * already gone. AWS refuses to delete an authorizer that a route uses.
 *
 * Follows the blueprint `aws/apigatewayv2/authorizer` at version 2.3.1.
 */
export const RouteAuth = apiSchema
  .defineOperations({
    create: async (params) => {
      let AuthorizerId: string;
      try {
        ({ AuthorizerId } =
          await apiGatewayV2Client().createAuthorizer(params));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      return { AuthorizerId };
    },
    find: async (params) => {
      const authorizer = await findOnlyInPages(
        listInApi(apiGatewayV2Client().getAuthorizers, params.ApiId),
        (item) => item.Name === params.Name,
        `API Gateway authorizer named ${params.Name} in API ${params.ApiId}`,
        (item) => item.AuthorizerId,
      );
      return { AuthorizerId: authorizer.AuthorizerId };
    },
    read: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      let output: GetAuthorizerOutput;
      try {
        output = await apiGatewayV2.getAuthorizer(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.getAuthorizer);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "API Gateway authorizer was not found",
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      return {
        ...key,
        AuthorizerType: output.AuthorizerType,
        IdentitySource: output.IdentitySource,
        JwtConfiguration: output.JwtConfiguration,
        Name: output.Name,
      };
    },
    update: async (key, _patch, params) => {
      try {
        await apiGatewayV2Client().updateAuthorizer({
          ...key,
          AuthorizerType: params.AuthorizerType,
          IdentitySource: params.IdentitySource,
          JwtConfiguration: params.JwtConfiguration,
          Name: params.Name,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    delete: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        await apiGatewayV2.deleteAuthorizer(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.deleteAuthorizer);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<AuthorizerDependencies>()
  .deriveParams(({ deps }) => ({
    ApiId: deps.api.outputRef("ApiId"),
  }));

export type AuthInstance = InstanceType<typeof RouteAuth>;
