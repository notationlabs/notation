// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type {
  DescribeUserPoolClientOutput,
  UpdateUserPoolClientInput,
} from "@notation/blueprints-aws-cognito-identity-provider";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";

const values = (
  await optionalPackage(
    "cognito-identity-provider",
    () =>
      import("@notation/blueprints-aws-cognito-identity-provider/user-pool-client"),
  )
).values;

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const unit = v.optional(v.picklist(values["TokenValidityUnits.AccessToken"]));

const tokenValidityUnits = v.strictObject({
  AccessToken: unit,
  IdToken: unit,
  RefreshToken: unit,
});

const analyticsConfiguration = v.strictObject({
  ApplicationId: v.optional(v.string()),
  ApplicationArn: v.optional(v.string()),
  RoleArn: v.optional(v.string()),
  ExternalId: v.optional(v.string()),
  UserDataShared: v.optional(v.boolean()),
});

const refreshTokenRotation = v.strictObject({
  Feature: v.picklist(values["RefreshTokenRotation.Feature"]),
  RetryGracePeriodSeconds: v.optional(wholeNumber(0, 60)),
});

const urls = v.pipe(v.array(v.string()), v.maxLength(100));

/** What an update resets when the request leaves it out. */
export type CognitoUserPoolClientSettings = {
  RefreshTokenValidity?: number;
  AccessTokenValidity?: number;
  IdTokenValidity?: number;
  TokenValidityUnits?: v.InferOutput<typeof tokenValidityUnits>;
  ReadAttributes?: string[];
  WriteAttributes?: string[];
  ExplicitAuthFlows?: (typeof values)["ExplicitAuthFlows"][number][];
  SupportedIdentityProviders?: string[];
  CallbackURLs?: string[];
  LogoutURLs?: string[];
  DefaultRedirectURI?: string;
  AllowedOAuthFlows?: (typeof values)["AllowedOAuthFlows"][number][];
  AllowedOAuthScopes?: string[];
  AllowedOAuthFlowsUserPoolClient?: boolean;
  AnalyticsConfiguration?: v.InferOutput<typeof analyticsConfiguration>;
  PreventUserExistenceErrors?: (typeof values)["PreventUserExistenceErrors"][number];
  EnableTokenRevocation?: boolean;
  EnablePropagateAdditionalUserContextData?: boolean;
  AuthSessionValidity?: number;
  RefreshTokenRotation?: v.InferOutput<typeof refreshTokenRotation>;
};

export type CognitoUserPoolClientKey = { UserPoolId: string; ClientId: string };

export type CognitoUserPoolClientUpdateParams =
  CognitoUserPoolClientSettings & {
    ClientName: string;
  };

export type CognitoUserPoolClientCreateParams =
  CognitoUserPoolClientUpdateParams & {
    UserPoolId: string;
    GenerateSecret?: boolean;
  };

export type CognitoUserPoolClientSchema = {
  Key: CognitoUserPoolClientKey;
  CreateParams: CognitoUserPoolClientCreateParams;
  UpdateParams: CognitoUserPoolClientUpdateParams;
  ReadResult: {};
};

const cognitoUserPoolClient = resource<CognitoUserPoolClientSchema>({
  type: "aws/cognito-identity-provider/CognitoUserPoolClient",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "client ID and secret",
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoUserPoolClientSchema = cognitoUserPoolClient.defineSchema({
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ClientId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Cognito allows several clients with the same name. */
  ClientName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w\s+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits, spaces and _ + = , . @ -",
      ),
    ),
  },
  /** Whether the client has a secret, which only a server can keep. */
  GenerateSecret: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    default: false,
  },
  /** In days, unless TokenValidityUnits says otherwise. */
  RefreshTokenValidity: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(0, 315_360_000),
  },
  /** In hours, unless TokenValidityUnits says otherwise. */
  AccessTokenValidity: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1, 86_400),
  },
  /** In hours, unless TokenValidityUnits says otherwise. */
  IdTokenValidity: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1, 86_400),
  },
  TokenValidityUnits: {
    propertyType: "param",
    presence: "optional",
    value: tokenValidityUnits,
  },
  /** The user attributes that the app can read. */
  ReadAttributes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /** The user attributes that the app can change. */
  WriteAttributes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /** The ways in which the app can sign a user in with the AWS SDK. */
  ExplicitAuthFlows: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.picklist(values.ExplicitAuthFlows)),
  },
  /** `COGNITO` for the users of the pool, and the names of other providers. */
  SupportedIdentityProviders: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  CallbackURLs: { propertyType: "param", presence: "optional", value: urls },
  LogoutURLs: { propertyType: "param", presence: "optional", value: urls },
  /** One of the CallbackURLs. */
  DefaultRedirectURI: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  AllowedOAuthFlows: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.picklist(values.AllowedOAuthFlows)),
      v.check(
        (flows) => !flows.includes("client_credentials") || flows.length === 1,
        "Cognito accepts client_credentials only without another flow",
      ),
    ),
  },
  AllowedOAuthScopes: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.array(v.string()), v.maxLength(50)),
  },
  /** Whether the client can use the OAuth settings above. */
  AllowedOAuthFlowsUserPoolClient: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  AnalyticsConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: analyticsConfiguration,
  },
  /** `ENABLED` hides from a sign-in whether the user exists. */
  PreventUserExistenceErrors: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PreventUserExistenceErrors),
  },
  EnableTokenRevocation: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  EnablePropagateAdditionalUserContextData: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The minutes that a user has for each step of a sign-in. */
  AuthSessionValidity: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(3, 15),
  },
  RefreshTokenRotation: {
    propertyType: "param",
    presence: "optional",
    value: refreshTokenRotation,
  },
} as const);

const SETTINGS = [
  "RefreshTokenValidity",
  "AccessTokenValidity",
  "IdTokenValidity",
  "TokenValidityUnits",
  "ReadAttributes",
  "WriteAttributes",
  "ExplicitAuthFlows",
  "SupportedIdentityProviders",
  "CallbackURLs",
  "LogoutURLs",
  "DefaultRedirectURI",
  "AllowedOAuthFlows",
  "AllowedOAuthScopes",
  "AllowedOAuthFlowsUserPoolClient",
  "AnalyticsConfiguration",
  "PreventUserExistenceErrors",
  "EnableTokenRevocation",
  "EnablePropagateAdditionalUserContextData",
  "AuthSessionValidity",
  "RefreshTokenRotation",
] as const;

// Fails to compile if an update resets a field that isn't in the list. An
// update keeps PublishSecretsInAWSSecretsManager when it is left out. Setting
// it can rotate or delete the secret, so deploy never sends it.
type Sent =
  (typeof SETTINGS)[number] | "UserPoolId" | "ClientId" | "ClientName";
type Kept = "PublishSecretsInAWSSecretsManager";
true satisfies [Exclude<keyof UpdateUserPoolClientInput, Sent | Kept>] extends [
  never,
]
  ? true
  : false;

/**
 * An app that signs in the users of a user pool. Cognito assigns the client
 * ID, and deploy never takes over a client that it didn't create. Delete
 * succeeds when the client or the pool is already gone.
 *
 * Deploy never reads the client's secret into its outputs or its state.
 *
 * Follows the blueprint `aws/cognito-identity-provider/user-pool-client` at version 1.0.0.
 */
export const CognitoUserPoolClient =
  cognitoUserPoolClientSchema.defineOperations({
    create: async (params) => {
      try {
        const { UserPoolClient } =
          await cognitoIdentityProviderClient().createUserPoolClient({
            ...params,
          });
        if (!UserPoolClient?.ClientId) {
          throw new Error(
            "Create did not return ClientId. Check the app clients of the user pool before you deploy again.",
          );
        }
        return { ClientId: UserPoolClient.ClientId };
      } catch (error) {
        throw createError(error);
      }
    },

    // GenerateSecret is left out, because Cognito never returns it.
    read: async (key, _context, params) => {
      const live = await describe(key);
      return {
        UserPoolId: key.UserPoolId,
        ClientId: key.ClientId,
        ClientName: live.ClientName,
        ...observedSettings<CognitoUserPoolClientSettings>(
          SETTINGS,
          live,
          params,
        ),
      };
    },

    update: async (key, patch, params) => {
      const live = await describe(key);
      try {
        await cognitoIdentityProviderClient().updateUserPoolClient({
          ...settingsToSend<CognitoUserPoolClientSettings>(
            SETTINGS,
            live,
            patch,
            params,
          ),
          UserPoolId: key.UserPoolId,
          ClientId: key.ClientId,
          ClientName: params.ClientName,
        });
      } catch (error) {
        throw callError(error);
      }
    },

    delete: async (key) => {
      try {
        await cognitoIdentityProviderClient().deleteUserPoolClient({
          UserPoolId: key.UserPoolId,
          ClientId: key.ClientId,
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CognitoUserPoolClient deletes its client ID and secret. Apps that use them can't sign users in until they have the new ones."
        : undefined,
  });

export type CognitoUserPoolClientInstance = InstanceType<
  typeof CognitoUserPoolClient
>;

async function describe(
  key: CognitoUserPoolClientKey,
): Promise<DescribeUserPoolClientOutput["UserPoolClient"]> {
  try {
    const { UserPoolClient } =
      await cognitoIdentityProviderClient().describeUserPoolClient({
        UserPoolId: key.UserPoolId,
        ClientId: key.ClientId,
      });
    return UserPoolClient;
  } catch (error) {
    throw readError(error, "CognitoUserPoolClient");
  }
}
