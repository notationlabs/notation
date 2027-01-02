// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import type { AdminGetUserOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import { refusePlainSecret } from "src/resources/utils/config-params";
import { configureNew } from "src/resources/utils/configure-new";
import {
  callError,
  createError,
  isNotFound,
  knownError,
  readError,
} from "src/resources/utils/cognito-errors";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";

type Attributes = Record<string, string>;

export type CognitoUserKey = { UserPoolId: string; Id: string };

export type CognitoUserUpdateParams = {
  Attributes?: Attributes;
  Enabled?: boolean;
  TemporaryPassword?: string;
  MessageAction?: "SUPPRESS";
  DesiredDeliveryMediums?: ("SMS" | "EMAIL")[];
};

export type CognitoUserCreateParams = CognitoUserUpdateParams & {
  UserPoolId: string;
  Username: string;
};

export type CognitoUserSchema = {
  Key: CognitoUserKey;
  CreateParams: CognitoUserCreateParams;
  UpdateParams: CognitoUserUpdateParams;
  ReadResult: {};
};

const cognitoUser = resource<CognitoUserSchema>({
  type: "aws/cognito-identity-provider/CognitoUser",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "user's account and profile",
  untested: true,
  // Cognito deletes the users with the pool.
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoUserSchema = cognitoUser.defineSchema({
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The username in Cognito. It is a generated one if the users of the pool
   * sign up with an email address or a phone number.
   */
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The email address or phone number in a pool whose users sign up with it. */
  Username: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\p{L}\p{M}\p{S}\p{N}\p{P}]{1,128}$/u,
        "Expected 1 to 128 characters without spaces",
      ),
    ),
  },
  /** The values by name. A custom attribute starts with `custom:`. */
  Attributes: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(v.string(), v.minLength(1), v.maxLength(32)),
        v.pipe(v.string(), v.maxLength(2048)),
      ),
      v.check(
        (attributes) => !("sub" in attributes),
        "Cognito sets sub itself",
      ),
    ),
  },
  /** Whether the user can sign in. Deploy leaves it alone while it is unset. */
  Enabled: { propertyType: "param", presence: "optional", value: v.boolean() },
  /**
   * The password for the first sign-in, as a credential. Used only when deploy
   * creates the user. Cognito makes one up if this is unset.
   */
  TemporaryPassword: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.string(),
  },
  /**
   * `SUPPRESS` sends no invitation. Used only when deploy creates the user.
   */
  MessageAction: {
    propertyType: "param",
    presence: "optional",
    value: v.literal("SUPPRESS"),
  },
  /**
   * How Cognito sends the invitation. Used only when deploy creates the user.
   */
  DesiredDeliveryMediums: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.picklist(["SMS", "EMAIL"])),
  },
} as const);

/**
 * Untested. Replacement is disabled. A user of a user pool. Create fails when
 * the pool has the user, and deploy never takes over a user that it didn't
 * create. Delete succeeds when the user or the pool is already gone.
 *
 * Follows the blueprint `aws/cognito-identity-provider/user` at version 1.0.0.
 */
export const CognitoUser = cognitoUserSchema.defineOperations({
  create: async (params, context) => {
    const { UserPoolId } = params;
    const Id =
      typeof context?.id === "string" ? context.id : await createUser(params);
    if (params.Enabled === false) {
      const key = { UserPoolId, Username: Id };
      await configureNew(
        `the user ${Id}`,
        context,
        { id: Id },
        {
          configure: () => setEnabled(key, false),
          delete: () => cognitoIdentityProviderClient().adminDeleteUser(key),
        },
      );
    }
    return { Id };
  },

  // Username is left out, because the live one can be the generated ID.
  read: async ({ UserPoolId, Id }, _context, params) => {
    const live = await getUser({ UserPoolId, Id });
    const attributes = attributesOf(live);
    return {
      UserPoolId,
      Id,
      ...(params?.Attributes && {
        Attributes: Object.fromEntries(
          Object.entries(params.Attributes).flatMap(([name, value]) => {
            // An empty value removes the attribute.
            const actual = attributes[name] ?? (value === "" ? "" : undefined);
            return actual === undefined ? [] : [[name, actual]];
          }),
        ),
      }),
      ...(params?.Enabled !== undefined && { Enabled: live.Enabled }),
    };
  },

  update: async ({ UserPoolId, Id }, patch, params, state) => {
    const cognito = cognitoIdentityProviderClient();
    const key = { UserPoolId, Username: Id };
    if ("Enabled" in patch && params.Enabled === false) {
      await setEnabled(key, false);
    }
    if ("Attributes" in patch) {
      const live = attributesOf(await getUser({ UserPoolId, Id }));
      const wanted = params.Attributes ?? {};
      const changed = changedAttributes(live, wanted);
      const removed = Object.keys(state.Attributes ?? {}).filter(
        (name) => !Object.hasOwn(wanted, name) && Object.hasOwn(live, name),
      );
      try {
        if (Object.keys(changed).length > 0) {
          await cognito.adminUpdateUserAttributes({
            ...key,
            UserAttributes: attributeList(changed),
          });
        }
        if (removed.length > 0) {
          await cognito.adminDeleteUserAttributes({
            ...key,
            UserAttributeNames: removed,
          });
        }
      } catch (error) {
        throw callError(error);
      }
    }
    if ("Enabled" in patch && params.Enabled === true) {
      await setEnabled(key, true);
    }
  },

  delete: async ({ UserPoolId, Id }) => {
    try {
      await cognitoIdentityProviderClient().adminDeleteUser({
        UserPoolId,
        Username: Id,
      });
    } catch (error) {
      if (isNotFound(error)) return;
      throw callError(error);
    }
  },

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this CognitoUser permanently deletes the user's account, profile and password."
      : undefined,

  deriveParams: ({ config }) => {
    refusePlainSecret(config, "TemporaryPassword");
    return {};
  },
});

export type CognitoUserInstance = InstanceType<typeof CognitoUser>;

/** Returns the username that Cognito gave the new user. */
async function createUser(params: CognitoUserCreateParams): Promise<string> {
  const { UserPoolId, Username, Attributes } = params;
  try {
    const { User } = await cognitoIdentityProviderClient().adminCreateUser({
      UserPoolId,
      Username,
      UserAttributes: Attributes && attributeList(Attributes),
      TemporaryPassword: params.TemporaryPassword,
      MessageAction: params.MessageAction,
      DesiredDeliveryMediums: params.DesiredDeliveryMediums,
    });
    if (!User?.Username) {
      throw new Error(
        "Create did not return Username. Check the users of the user pool before you deploy again.",
      );
    }
    return User.Username;
  } catch (error) {
    // Plain errors, because deploy takes over a resource that is reported as
    // existing.
    if (errorMetadata(error)?.code === "AliasExistsException") {
      throw new Error(
        `Another user of the pool ${UserPoolId} has the email address, phone number or preferred username of ${Username}. Notation doesn't take it from them. Change it in your code, or remove it from the other user.`,
        { cause: error },
      );
    }
    if (knownError(error)?.kind === "already exists") {
      throw new Error(
        `The user pool ${UserPoolId} already has the user ${Username}, and Notation can't confirm that this deployment created them. If you changed the ID of the resource in your code, change it back. Otherwise, choose another username. Delete the user and deploy again only if nobody uses the account.`,
        { cause: error },
      );
    }
    throw createError(error);
  }
}

async function setEnabled(
  key: { UserPoolId: string; Username: string },
  enabled: boolean,
): Promise<void> {
  const cognito = cognitoIdentityProviderClient();
  try {
    await (enabled
      ? cognito.adminEnableUser(key)
      : cognito.adminDisableUser(key));
  } catch (error) {
    throw callError(error);
  }
}

async function getUser({
  UserPoolId,
  Id,
}: CognitoUserKey): Promise<AdminGetUserOutput> {
  try {
    return await cognitoIdentityProviderClient().adminGetUser({
      UserPoolId,
      Username: Id,
    });
  } catch (error) {
    throw readError(error, "CognitoUser");
  }
}

const attributeList = (attributes: Attributes) =>
  Object.entries(attributes).map(([Name, Value]) => ({ Name, Value }));

const attributesOf = ({ UserAttributes }: AdminGetUserOutput): Attributes =>
  Object.fromEntries(
    (UserAttributes ?? []).flatMap(({ Name, Value }) =>
      Name === undefined ? [] : [[Name, Value ?? ""]],
    ),
  );

/**
 * Returns the attributes to send. Only those that differ, because Cognito
 * refuses one that can't change. A new email address or phone number also needs
 * its `_verified` attribute, because Cognito resets that one.
 */
function changedAttributes(live: Attributes, wanted: Attributes): Attributes {
  const differs = (name: string) =>
    Object.hasOwn(wanted, name) && (live[name] ?? "") !== wanted[name];
  return Object.fromEntries(
    Object.entries(wanted).filter(
      ([name]) =>
        differs(name) ||
        (name.endsWith("_verified") &&
          differs(name.slice(0, -"_verified".length))),
    ),
  );
}
