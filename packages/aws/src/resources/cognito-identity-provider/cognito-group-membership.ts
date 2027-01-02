// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoGroup } from "./cognito-group";
import { CognitoUser } from "./cognito-user";
import { CognitoUserPool } from "./cognito-user-pool";

export type CognitoGroupMembershipKey = {
  UserPoolId: string;
  GroupName: string;
  Username: string;
};

export type CognitoGroupMembershipSchema = {
  Key: CognitoGroupMembershipKey;
  CreateParams: CognitoGroupMembershipKey;
  UpdateParams: {};
  ReadResult: {};
};

const cognitoGroupMembership = resource<CognitoGroupMembershipSchema>({
  type: "aws/cognito-identity-provider/CognitoGroupMembership",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: false,
  // Adding a user who is already in the group succeeds.
  requireCreateResult: true,
  // Each of them takes the membership with it when it is deleted.
  blocksDeleteOf: [CognitoUserPool.type, CognitoGroup.type, CognitoUser.type],
});

const keyParam = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
} as const;

const cognitoGroupMembershipSchema = cognitoGroupMembership.defineSchema({
  UserPoolId: { ...keyParam, secondaryKey: true },
  GroupName: { ...keyParam, secondaryKey: true },
  /** The `Id` of a `CognitoUser`, or the username of another user. */
  Username: { ...keyParam, primaryKey: true },
} as const);

/**
 * Puts a user of a user pool in a group. Create fails when the user is in the
 * group. Delete succeeds when the membership, the user, the group or the pool is
 * already gone. If someone else adds the user between the read and the create,
 * deploy takes the membership over.
 *
 * Follows the blueprint `aws/cognito-identity-provider/group-membership` at version 1.0.0.
 */
export const CognitoGroupMembership =
  cognitoGroupMembershipSchema.defineOperations({
    create: async (params) => {
      if (await isMember(params)) {
        throw new Error(
          `The user ${params.Username} is already in the group ${params.GroupName}, and Notation can't confirm that this deployment added them. If you changed the ID of the resource in your code, change it back. Otherwise, remove the user from the group in Cognito and deploy again.`,
        );
      }
      try {
        await cognitoIdentityProviderClient().adminAddUserToGroup(
          keyOf(params),
        );
      } catch (error) {
        throw createError(error);
      }
    },

    read: async (key) => {
      if (!(await isMember(key))) {
        throw new ResourceNotFoundError("CognitoGroupMembership was not found");
      }
      return keyOf(key);
    },

    delete: async (key) => {
      try {
        await cognitoIdentityProviderClient().adminRemoveUserFromGroup(
          keyOf(key),
        );
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CognitoGroupMembership takes the user out of the group, and so takes away the access that the group gives. Declare another membership with its own ID, and then remove this one."
        : undefined,
  });

export type CognitoGroupMembershipInstance = InstanceType<
  typeof CognitoGroupMembership
>;

const keyOf = ({
  UserPoolId,
  GroupName,
  Username,
}: CognitoGroupMembershipKey): CognitoGroupMembershipKey => ({
  UserPoolId,
  GroupName,
  Username,
});

async function isMember({
  UserPoolId,
  GroupName,
  Username,
}: CognitoGroupMembershipKey): Promise<boolean> {
  let NextToken: string | undefined;
  do {
    let page;
    try {
      page = await cognitoIdentityProviderClient().adminListGroupsForUser({
        UserPoolId,
        Username,
        NextToken,
      });
    } catch (error) {
      throw readError(error, `The user ${Username}`);
    }
    if (page.Groups?.some((group) => group.GroupName === GroupName)) {
      return true;
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return false;
}
