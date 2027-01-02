// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { SetIdentityPoolRolesInput } from "@notation/blueprints-aws-cognito-identity";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { cognitoIdentityClient } from "./client";
import { CognitoIdentityPool } from "./cognito-identity-pool";

const values = (
  await optionalPackage(
    "cognito-identity",
    () =>
      import("@notation/blueprints-aws-cognito-identity/identity-pool-roles"),
  )
).values;

const roles = v.pipe(
  v.strictObject({
    authenticated: v.optional(v.string()),
    unauthenticated: v.optional(v.string()),
  }),
  v.check(
    ({ authenticated, unauthenticated }) =>
      authenticated !== undefined || unauthenticated !== undefined,
    "Expected the role of authenticated or unauthenticated users",
  ),
);

/** What a user gets when no rule matches, or when a token has several roles. */
const AmbiguousRoleResolution = v.picklist(
  values["RoleMappings[].AmbiguousRoleResolution"],
);

const roleMapping = v.variant("Type", [
  /** Takes the role from the claims that Cognito writes into the token. */
  v.strictObject({ Type: v.literal("Token"), AmbiguousRoleResolution }),
  /** Takes the role of the first rule that matches a claim of the token. */
  v.strictObject({
    Type: v.literal("Rules"),
    AmbiguousRoleResolution,
    RulesConfiguration: v.strictObject({
      Rules: v.pipe(
        v.array(
          v.strictObject({
            Claim: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
            MatchType: v.picklist(
              values["RoleMappings[].RulesConfiguration.Rules[].MatchType"],
            ),
            Value: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
            RoleARN: v.string(),
          }),
        ),
        v.minLength(1),
      ),
    }),
  }),
]);

export type CognitoIdentityPoolRolesUpdateParams = {
  Roles: v.InferOutput<typeof roles>;
  RoleMappings?: Record<string, v.InferOutput<typeof roleMapping>>;
};

export type CognitoIdentityPoolRolesSchema = {
  Key: { IdentityPoolId: string };
  CreateParams: {
    IdentityPoolId: string;
  } & CognitoIdentityPoolRolesUpdateParams;
  UpdateParams: CognitoIdentityPoolRolesUpdateParams;
  ReadResult: {};
};

const cognitoIdentityPoolRoles = resource<CognitoIdentityPoolRolesSchema>({
  type: "aws/cognito-identity/CognitoIdentityPoolRoles",
  provider: "@notation/aws/resources/cognito-identity",
  deletes: false,
  // SetIdentityPoolRoles replaces the roles that a pool has, whoever set them.
  requireCreateResult: true,
  // The roles belong to the pool, and are lost with it.
  blocksDeleteOf: [CognitoIdentityPool.type],
});

const cognitoIdentityPoolRolesSchema = cognitoIdentityPoolRoles.defineSchema({
  IdentityPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** The role of users who signed in, and that of guests. */
  Roles: { propertyType: "param", presence: "required", value: roles },
  /**
   * How a token chooses another role, by provider. The name of a user pool is
   * followed by a colon and the ID of the app client.
   */
  RoleMappings: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.pipe(v.record(v.string(), roleMapping), v.maxEntries(10)),
  },
} as const);

/**
 * The IAM roles that the users of an identity pool get. Cognito keeps one set of
 * them for each pool. Create fails when the pool has roles. Delete removes the
 * roles, and succeeds when the pool is already gone. If someone else sets roles
 * between the read and the create, deploy replaces them.
 *
 * Follows the blueprint `aws/cognito-identity/identity-pool-roles` at version 1.0.0.
 */
export const CognitoIdentityPoolRoles =
  cognitoIdentityPoolRolesSchema.defineOperations({
    create: async (params) => {
      if (hasRoles(await getRoles(params.IdentityPoolId))) {
        throw new Error(
          `The identity pool ${params.IdentityPoolId} already has roles, and Notation can't confirm that this deployment set them. If you changed the ID of the resource in your code, change it back. Otherwise, copy the roles that you need into your code, remove them from the pool in Cognito and deploy again.`,
        );
      }
      try {
        await setRoles(params);
      } catch (error) {
        throw createError(error);
      }
    },

    read: async ({ IdentityPoolId }) => {
      const live = await getRoles(IdentityPoolId);
      if (!hasRoles(live)) {
        throw new ResourceNotFoundError(
          "CognitoIdentityPoolRoles was not found",
        );
      }
      return {
        IdentityPoolId,
        Roles: live.Roles ?? {},
        RoleMappings: live.RoleMappings ?? {},
      };
    },

    update: async (key, _patch, params) => {
      try {
        await setRoles({ ...params, ...key });
      } catch (error) {
        throw callError(error);
      }
    },

    // Cognito has no call that deletes the roles. Empty ones remove them.
    delete: async ({ IdentityPoolId }) => {
      try {
        await setRoles({ IdentityPoolId, Roles: {}, RoleMappings: {} });
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CognitoIdentityPoolRoles removes the roles of the identity pool, so its users get no new AWS credentials. For another pool, declare other roles with their own ID."
        : undefined,
  });

export type CognitoIdentityPoolRolesInstance = InstanceType<
  typeof CognitoIdentityPoolRoles
>;

type LiveRoles = Awaited<ReturnType<typeof getRoles>>;

const hasRoles = ({ Roles, RoleMappings }: LiveRoles) =>
  Object.keys({ ...Roles, ...RoleMappings }).length > 0;

async function getRoles(IdentityPoolId: string) {
  try {
    return await cognitoIdentityClient().getIdentityPoolRoles({
      IdentityPoolId,
    });
  } catch (error) {
    throw readError(error, "The identity pool of CognitoIdentityPoolRoles");
  }
}

const setRoles = ({
  IdentityPoolId,
  Roles,
  RoleMappings = {},
}: CognitoIdentityPoolRolesSchema["CreateParams"]) =>
  cognitoIdentityClient().setIdentityPoolRoles({
    IdentityPoolId,
    Roles: Roles as SetIdentityPoolRolesInput["Roles"],
    RoleMappings,
  });
