// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { DescribeResourceServerOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";
import { observedSettings } from "src/resources/utils/settings";

const scopes = v.pipe(
  v.array(
    v.strictObject({
      /** An app asks for the scope as `<Identifier>/<ScopeName>`. */
      ScopeName: v.pipe(
        v.string(),
        v.regex(
          /^[\x21\x23-\x2E\x30-\x5B\x5D-\x7E]{1,256}$/,
          'Expected 1 to 256 printable ASCII characters without spaces, / " or \\',
        ),
      ),
      ScopeDescription: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    }),
  ),
  v.maxLength(100, "Expected at most 100 scopes"),
);

export type CognitoResourceServerKey = {
  UserPoolId: string;
  Identifier: string;
};

export type CognitoResourceServerSettings = {
  Name: string;
  Scopes?: v.InferOutput<typeof scopes>;
};

export type CognitoResourceServerSchema = {
  Key: CognitoResourceServerKey;
  CreateParams: CognitoResourceServerKey & CognitoResourceServerSettings;
  UpdateParams: CognitoResourceServerSettings;
  ReadResult: {};
};

const cognitoResourceServer = resource<CognitoResourceServerSchema>({
  type: "aws/cognito-identity-provider/CognitoResourceServer",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "scopes that app clients use",
  requireCreateResult: true,
  // Only another identifier or pool replaces the server, so both can exist.
  replaceCreatesFirst: true,
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoResourceServerSchema = cognitoResourceServer.defineSchema({
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /** The start of each scope, such as the URL of the API. */
  Identifier: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\x21\x23-\x5B\x5D-\x7E]{1,256}$/,
        'Expected 1 to 256 printable ASCII characters without spaces, " or \\',
      ),
    ),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w\s+=,.@-]{1,256}$/,
        "Expected 1 to 256 letters, digits, spaces and _ + = , . @ -",
      ),
    ),
  },
  Scopes: {
    propertyType: "param",
    presence: "optional",
    value: scopes,
    default: [],
  },
} as const);

/**
 * An API that a user pool issues access tokens for, with its scopes. Create
 * fails when the pool has a resource server with the identifier. Delete
 * succeeds when the server or the pool is already gone.
 *
 * Follows the blueprint `aws/cognito-identity-provider/resource-server` at version 1.0.0.
 */
export const CognitoResourceServer =
  cognitoResourceServerSchema.defineOperations({
    // The blueprint doesn't say what a create does if the identifier is taken.
    create: async (params) => {
      if (await exists(params)) {
        throw new Error(
          `The user pool ${params.UserPoolId} already has a resource server with the identifier ${params.Identifier}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another identifier, or delete the resource server and deploy again if no app needs its scopes.`,
        );
      }
      try {
        await cognitoIdentityProviderClient().createResourceServer(
          request(params, params),
        );
      } catch (error) {
        throw createError(error);
      }
    },

    read: async (key, _context, params) => {
      const live = await describe(key).catch((error) => {
        throw readError(error, "CognitoResourceServer");
      });
      const Scopes = live.Scopes ?? [];
      return {
        UserPoolId: key.UserPoolId,
        Identifier: key.Identifier,
        Name: live.Name,
        Scopes,
        // Cognito can return the scopes in another order.
        ...observedSettings<Pick<CognitoResourceServerSettings, "Scopes">>(
          ["Scopes"],
          { Scopes },
          params,
        ),
      };
    },

    update: async (key, _patch, params) => {
      try {
        await cognitoIdentityProviderClient().updateResourceServer(
          request(key, params),
        );
      } catch (error) {
        throw callError(error);
      }
    },

    delete: async (key) => {
      try {
        await cognitoIdentityProviderClient().deleteResourceServer({
          UserPoolId: key.UserPoolId,
          Identifier: key.Identifier,
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },
  });

export type CognitoResourceServerInstance = InstanceType<
  typeof CognitoResourceServer
>;

const request = (
  key: CognitoResourceServerKey,
  params: CognitoResourceServerSettings,
) => ({
  UserPoolId: key.UserPoolId,
  Identifier: key.Identifier,
  Name: params.Name,
  Scopes: params.Scopes ?? [],
});

async function describe(
  key: CognitoResourceServerKey,
): Promise<DescribeResourceServerOutput["ResourceServer"]> {
  const { ResourceServer } =
    await cognitoIdentityProviderClient().describeResourceServer({
      UserPoolId: key.UserPoolId,
      Identifier: key.Identifier,
    });
  return ResourceServer;
}

async function exists(key: CognitoResourceServerKey): Promise<boolean> {
  try {
    await describe(key);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw callError(error);
  }
}
