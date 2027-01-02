// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetGroupOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import {
  callError,
  createError,
  isNotFound,
  knownError,
  readError,
} from "src/resources/utils/cognito-errors";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";

export type CognitoGroupKey = { UserPoolId: string; GroupName: string };

export type CognitoGroupSettings = {
  Description?: string;
  RoleArn?: string;
  Precedence?: number;
};

export type CognitoGroupSchema = {
  Key: CognitoGroupKey;
  CreateParams: CognitoGroupKey & CognitoGroupSettings;
  UpdateParams: CognitoGroupSettings;
  ReadResult: {};
};

const cognitoGroup = resource<CognitoGroupSchema>({
  type: "aws/cognito-identity-provider/CognitoGroup",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "user memberships",
  requireCreateResult: true,
  // Only another name or pool replaces a group, so both can exist.
  replaceCreatesFirst: true,
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoGroupSchema = cognitoGroup.defineSchema({
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  GroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\p{L}\p{M}\p{S}\p{N}\p{P}]{1,128}$/u,
        "Expected 1 to 128 characters without spaces",
      ),
    ),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(2_048)),
  },
  /** The IAM role that the members of the group prefer. */
  RoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** A group with a lower number goes first. */
  Precedence: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0)),
  },
} as const);

const SETTINGS = ["Description", "RoleArn", "Precedence"] as const;

/**
 * A group of the users of a user pool. Create fails when the pool has a group
 * with the name, and deploy doesn't take it over. Delete succeeds when the
 * group or the pool is already gone. Deploy doesn't manage the members.
 *
 * Follows the blueprint `aws/cognito-identity-provider/group` at version 1.0.0.
 */
export const CognitoGroup = cognitoGroupSchema.defineOperations({
  create: async (params) => {
    try {
      await cognitoIdentityProviderClient().createGroup({
        UserPoolId: params.UserPoolId,
        GroupName: params.GroupName,
        Description: params.Description,
        RoleArn: params.RoleArn,
        Precedence: params.Precedence,
      });
    } catch (error) {
      // A plain error, because deploy takes over a resource that is reported
      // as existing.
      if (knownError(error)?.kind === "already exists") {
        throw new Error(
          `The user pool ${params.UserPoolId} already has a group named ${params.GroupName}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. Delete the group and deploy again only if it is yours and you don't need its members.`,
          { cause: error },
        );
      }
      throw createError(error);
    }
  },

  read: async (key, _context, params) => ({
    UserPoolId: key.UserPoolId,
    GroupName: key.GroupName,
    ...observedSettings<CognitoGroupSettings>(
      SETTINGS,
      await getGroup(key),
      params,
    ),
  }),

  // The blueprint doesn't say what an update does to a field that it leaves
  // out, so each one that has a value is sent, and an empty description clears
  // the old one.
  update: async (key, patch, params) => {
    const live = await getGroup(key);
    try {
      await cognitoIdentityProviderClient().updateGroup({
        Description: live.Description && "",
        ...settingsToSend<CognitoGroupSettings>(SETTINGS, live, patch, params),
        UserPoolId: key.UserPoolId,
        GroupName: key.GroupName,
      });
    } catch (error) {
      throw callError(error);
    }
  },

  delete: async (key) => {
    try {
      await cognitoIdentityProviderClient().deleteGroup({
        UserPoolId: key.UserPoolId,
        GroupName: key.GroupName,
      });
    } catch (error) {
      if (isNotFound(error)) return;
      throw callError(error);
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this CognitoGroup removes all of its users from the group.";
    }
    if (!desired) return undefined;
    const removed = (["RoleArn", "Precedence"] as const).find(
      (name) => previous[name] !== undefined && desired[name] === undefined,
    );
    return removed
      ? `Notation can't confirm that Cognito removes the ${removed} of a group, so the group could keep it. Set ${removed} back or to another value, or declare a group with another ID and name.`
      : undefined;
  },
});

export type CognitoGroupInstance = InstanceType<typeof CognitoGroup>;

async function getGroup(
  key: CognitoGroupKey,
): Promise<GetGroupOutput["Group"]> {
  try {
    const { Group } = await cognitoIdentityProviderClient().getGroup({
      UserPoolId: key.UserPoolId,
      GroupName: key.GroupName,
    });
    return Group;
  } catch (error) {
    throw readError(error, "CognitoGroup");
  }
}
