// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { DescribeIdentityProviderOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import {
  callError,
  createError,
  isNotFound,
  knownError,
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
      import("@notation/blueprints-aws-cognito-identity-provider/identity-provider"),
  )
).values;

export type CognitoIdentityProviderKey = {
  UserPoolId: string;
  ProviderName: string;
};

export type CognitoIdentityProviderSettings = {
  AttributeMapping?: Record<string, string>;
  IdpIdentifiers?: string[];
  AcrMapping?: Record<string, string>;
};

export type CognitoIdentityProviderUpdateParams =
  CognitoIdentityProviderSettings & { ProviderDetails: Record<string, string> };

export type CognitoIdentityProviderSchema = {
  Key: CognitoIdentityProviderKey;
  CreateParams: CognitoIdentityProviderKey &
    CognitoIdentityProviderUpdateParams & {
      ProviderType: (typeof values)["ProviderType"][number];
    };
  UpdateParams: CognitoIdentityProviderUpdateParams;
  ReadResult: {};
};

const cognitoIdentityProvider = resource<CognitoIdentityProviderSchema>({
  type: "aws/cognito-identity-provider/CognitoIdentityProvider",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "sign-ins through the provider",
  requireCreateResult: true,
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoIdentityProviderSchema = cognitoIdentityProvider.defineSchema({
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ProviderName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(32),
      v.regex(
        /^[^_\p{Z}][\p{L}\p{M}\p{S}\p{N}\p{P}][^_\p{Z}]+$/u,
        "Expected 3 to 32 characters without spaces, and with no _ at the start or the end",
      ),
    ),
  },
  ProviderType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.ProviderType),
  },
  /**
   * The settings of the provider, such as `client_id`. The keys depend on the
   * type. Plans and logs hide the values, because one can be a secret.
   */
  ProviderDetails: {
    propertyType: "param",
    presence: "required",
    sensitive: { path: ["*"] },
    value: v.record(v.string(), v.string()),
  },
  /** The provider's attribute for each attribute of the user pool. */
  AttributeMapping: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
  },
  /** Other names with which an app can choose the provider. */
  IdpIdentifiers: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.pipe(v.string(), v.regex(/^[\w\s+=.@-]{1,40}$/))),
      v.maxLength(50),
    ),
  },
  AcrMapping: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.record(v.string(), v.string()), v.maxEntries(4)),
  },
} as const);

const SETTINGS = ["AttributeMapping", "IdpIdentifiers", "AcrMapping"] as const;

/**
 * A service, such as Google or a company's SAML login, through which users sign
 * in to a user pool. Create fails when the pool has a provider with the name,
 * and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/cognito-identity-provider/identity-provider` at version 1.0.0.
 */
export const CognitoIdentityProvider =
  cognitoIdentityProviderSchema.defineOperations({
    create: async (params) => {
      try {
        await cognitoIdentityProviderClient().createIdentityProvider({
          UserPoolId: params.UserPoolId,
          ProviderName: params.ProviderName,
          ProviderType: params.ProviderType,
          ProviderDetails: params.ProviderDetails,
          AttributeMapping: params.AttributeMapping,
          IdpIdentifiers: params.IdpIdentifiers,
          AcrMapping: params.AcrMapping,
        });
      } catch (error) {
        if (knownError(error)?.kind === "already exists") {
          throw new Error(
            `The user pool ${params.UserPoolId} already has an identity provider named ${params.ProviderName}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name, or delete the provider and deploy again if nobody signs in through it.`,
            { cause: error },
          );
        }
        throw createError(error);
      }
    },

    // ProviderDetails is left out, because it can have a secret and keys that
    // Cognito added.
    read: async (key, _context, params) => ({
      UserPoolId: key.UserPoolId,
      ProviderName: key.ProviderName,
      ...observedSettings<CognitoIdentityProviderSettings>(
        SETTINGS,
        await describe(key),
        params,
      ),
    }),

    // The blueprint doesn't say what an update does to a field that it leaves
    // out, so each one that has a value is sent, and an empty value clears the
    // old one.
    update: async (key, patch, params) => {
      const live = await describe(key);
      const settings = settingsToSend<CognitoIdentityProviderSettings>(
        SETTINGS,
        live,
        patch,
        params,
      );
      try {
        await cognitoIdentityProviderClient().updateIdentityProvider({
          IdpIdentifiers: live.IdpIdentifiers && [],
          AcrMapping: live.AcrMapping && {},
          ...settings,
          AttributeMapping: withUsername(
            settings.AttributeMapping,
            live.AttributeMapping,
          ),
          UserPoolId: key.UserPoolId,
          ProviderName: key.ProviderName,
          ProviderDetails: withLiveSecrets(
            params.ProviderDetails,
            live.ProviderDetails,
          ),
        });
      } catch (error) {
        throw callError(error);
      }
    },

    delete: async (key) => {
      try {
        await cognitoIdentityProviderClient().deleteIdentityProvider({
          UserPoolId: key.UserPoolId,
          ProviderName: key.ProviderName,
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CognitoIdentityProvider deletes the provider, so users can't sign in through it. Under another name they also get new accounts."
        : undefined,
  });

export type CognitoIdentityProviderInstance = InstanceType<
  typeof CognitoIdentityProvider
>;

/**
 * Keeps the mapping of the username, which Cognito adds itself and no config
 * needs. Cognito adds it again to a mapping with other attributes, but an empty
 * mapping removes it.
 */
const withUsername = (
  sent: Record<string, string> | undefined,
  live: Record<string, string> | undefined,
): Record<string, string> | undefined =>
  (sent || live) && {
    ...(live?.username && { username: live.username }),
    ...sent,
  };

/** A credential that didn't change is undefined, but Cognito needs a value. */
function withLiveSecrets(
  details: Record<string, string | undefined>,
  live: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(details).map(([name, value]) => {
      const known = value ?? live[name];
      if (known === undefined) {
        throw new Error(
          `Cognito didn't return the current ${name} of the identity provider, which the update needs. Deploy a new value for ${name} in the same change.`,
        );
      }
      return [name, known];
    }),
  );
}

async function describe(
  key: CognitoIdentityProviderKey,
): Promise<DescribeIdentityProviderOutput["IdentityProvider"]> {
  try {
    const { IdentityProvider } =
      await cognitoIdentityProviderClient().describeIdentityProvider({
        UserPoolId: key.UserPoolId,
        ProviderName: key.ProviderName,
      });
    return IdentityProvider;
  } catch (error) {
    throw readError(error, "CognitoIdentityProvider");
  }
}
