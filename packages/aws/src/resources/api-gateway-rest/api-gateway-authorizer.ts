// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetAuthorizerOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  createWithId,
  fieldOperations,
  fixedNames,
  fixedParam,
  inApiQueue,
  isOther,
  listOperations,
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

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/authorizer"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayAuthorizer";

const nonEmpty = <Item extends v.GenericSchema>(item: Item) =>
  v.pipe(v.array(item), v.minLength(1));

const items = {
  RestApiId: parentId,
  AuthorizerId: ownId,
  AuthorizerName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** `TOKEN` and `REQUEST` ask a Lambda function. */
  Type: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.type),
  },
  /** The ARNs of the user pools, for `COGNITO_USER_POOLS`. */
  ProviderARNs: {
    propertyType: "param",
    presence: "optional",
    value: nonEmpty(v.string()),
  },
  /** A text of your own for OpenAPI. It has no effect on requests. */
  AuthType: optionalText,
  /** The invocation URI of the Lambda function. */
  AuthorizerUri: optionalText,
  /**
   * The ARN of a role with which API Gateway calls the function. Without it,
   * the policy of the function must allow the call.
   */
  AuthorizerCredentials: optionalText,
  /** Where the identity is, such as `method.request.header.Authorization`. */
  IdentitySource: optionalText,
  /** A regular expression that the token must match. */
  IdentityValidationExpression: optionalText,
  /** How long API Gateway keeps a result. 0 asks for each request. */
  AuthorizerResultTtlInSeconds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3600)),
  },
  /** The issuers that a `JWT` authorizer trusts. It can't change. */
  JwtConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.strictObject({
      issuers: nonEmpty(
        v.strictObject({
          issuer: v.string(),
          audiences: nonEmpty(v.string()),
          additionalClaims: v.optional(
            v.array(
              v.strictObject({
                claimName: v.string(),
                format: v.picklist(
                  values[
                    "jwtConfiguration.issuers[].additionalClaims[].format"
                  ],
                ),
                required: v.optional(v.boolean()),
                expectedValues: v.optional(v.array(v.string())),
              }),
            ),
          ),
        }),
      ),
      defaultAlgorithms: nonEmpty(
        v.picklist(values["jwtConfiguration.defaultAlgorithms"]),
      ),
    }),
    rejectReplace: fixedParam(
      "JwtConfiguration of an authorizer",
      "Declare another authorizer with its own ID, and use that one in your methods.",
    ),
  },
} as const;

const FIELDS: Record<string, Field> = {
  AuthorizerName: { path: "/name" },
  Type: { path: "/type" },
  AuthType: { path: "/authType" },
  AuthorizerUri: { path: "/authorizerUri" },
  AuthorizerCredentials: { path: "/authorizerCredentials" },
  IdentitySource: { path: "/identitySource", removable: true },
  IdentityValidationExpression: { path: "/identityValidationExpression" },
  AuthorizerResultTtlInSeconds: {
    path: "/authorizerResultTtlInSeconds",
    hasDefault: true,
  },
};

/**
 * Untested. Replacement is disabled. Decides who can call the methods that use
 * it. Create always makes another authorizer.
 *
 * Follows the blueprint `aws/api-gateway/authorizer` at version 1.0.0.
 */
export const APIGatewayAuthorizer = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayAuthorizer",
  provider: PROVIDER,
  deletes: false,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: (params) =>
      inApiQueue(params.RestApiId, async () => ({
        AuthorizerId: await createWithId(NAME, () =>
          apiGatewayClient().createAuthorizer({
            restApiId: params.RestApiId,
            name: params.AuthorizerName,
            type: params.Type,
            providerARNs: params.ProviderARNs,
            authType: params.AuthType,
            authorizerUri: params.AuthorizerUri,
            authorizerCredentials: params.AuthorizerCredentials,
            identitySource: params.IdentitySource,
            identityValidationExpression: params.IdentityValidationExpression,
            authorizerResultTtlInSeconds: params.AuthorizerResultTtlInSeconds,
            jwtConfiguration: params.JwtConfiguration,
          }),
        ),
      })),

    // JwtConfiguration is left out, because an update can't change it.
    read: async (key, _context, params) => ({
      ...key,
      ...observe(params, settingsOf(await readAuthorizer(key))),
    }),

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = await readAuthorizer(key);
        const operations = fieldOperations(
          FIELDS,
          patch,
          params,
          settingsOf(live),
        );
        if ("ProviderARNs" in patch) {
          operations.push(
            ...listOperations(
              "/providerARNs",
              params.ProviderARNs,
              live.providerARNs,
            ),
          );
        }
        await sendPatch(operations, (input) =>
          apiGatewayClient().updateAuthorizer({ ...request(key), ...input }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteAuthorizer(request(key))),
      ),

    rejectChange: (previous, desired) => {
      const type = desired?.Type;
      if (
        isOther(previous.Type, type) &&
        !(asksLambda(previous.Type) && asksLambda(type))
      ) {
        return `Notation can't change Type of an authorizer from ${previous.Type} to ${type}, because the two need other params. Declare another authorizer with its own ID, move your methods to it, then remove this one.`;
      }
      return refuseRemoval(previous, desired, fixedNames(FIELDS));
    },

    deriveParams: ({ config }) => {
      checkType(config);
      return {};
    },
  });

export type APIGatewayAuthorizerInstance = InstanceType<
  typeof APIGatewayAuthorizer
>;

type Key = { RestApiId: string; AuthorizerId: string };

const request = ({ RestApiId, AuthorizerId }: Key) => ({
  restApiId: RestApiId,
  authorizerId: AuthorizerId,
});

/** The types that each param is for. */
const USED_BY: Record<string, string[]> = {
  ProviderARNs: ["COGNITO_USER_POOLS"],
  AuthorizerUri: ["TOKEN", "REQUEST"],
  AuthorizerCredentials: ["TOKEN", "REQUEST"],
  JwtConfiguration: ["JWT"],
  AuthorizerResultTtlInSeconds: ["TOKEN", "REQUEST", "COGNITO_USER_POOLS"],
};

/** Throws if the config has a param that the type doesn't use. */
function checkType(config: object): void {
  const type = ownProperty(config, "Type")?.value;
  if (typeof type !== "string") return;
  for (const [name, types] of Object.entries(USED_BY)) {
    const property = ownProperty(config, name);
    // A value that deploy doesn't know yet is a getter.
    const set = property?.get ?? property?.value;
    if (set !== undefined && !types.includes(type)) {
      throw new Error(
        `An authorizer of the type ${type} can't have ${name}, which is for ${types.join(", ")}.`,
      );
    }
  }
  if (type === "JWT" && !ownProperty(config, "JwtConfiguration")) {
    throw new Error("An authorizer of the type JWT needs JwtConfiguration.");
  }
}

const ownProperty = (config: object, name: string) =>
  Object.getOwnPropertyDescriptor(config, name);

const asksLambda = (type: unknown) => type === "TOKEN" || type === "REQUEST";

const readAuthorizer = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getAuthorizer(request(key)));

const settingsOf = (live: GetAuthorizerOutput) => ({
  AuthorizerName: live.name,
  Type: live.type,
  ProviderARNs: live.providerARNs,
  AuthType: live.authType,
  AuthorizerUri: live.authorizerUri,
  AuthorizerCredentials: live.authorizerCredentials,
  IdentitySource: live.identitySource,
  IdentityValidationExpression: live.identityValidationExpression,
  AuthorizerResultTtlInSeconds: live.authorizerResultTtlInSeconds,
});
