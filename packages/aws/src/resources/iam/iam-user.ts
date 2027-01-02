// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetUserOutput,
  UpdateUserInput,
} from "@notation/blueprints-aws-iam";
import { tagsValue } from "src/resources/tags";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { confirmDelete, createError, readError } from "./errors";

export type IAMUserKey = { UserName: string };

export type IAMUserUpdateParams = {
  Path?: string;
  PermissionsBoundary?: string | null;
  Tags?: Tags;
};

export type IAMUserSchema = {
  Key: IAMUserKey;
  CreateParams: IAMUserKey & IAMUserUpdateParams;
  UpdateParams: IAMUserUpdateParams;
  ReadResult: { Arn: string; UserId: string };
};

const iamUser = resource<IAMUserSchema>({
  type: "aws/iam/IAMUser",
  provider: "@notation/aws/resources",
  deletes: false,
  requireCreateResult: true,
  readLagsCreate: true,
});

const iamUserSchema = iamUser.defineSchema({
  /** The name, which is unique in the account whatever its letter case. */
  UserName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,64}$/,
        "Expected 1 to 64 letters, digits and _ + = , . @ -",
      ),
    ),
    rejectReplace: () =>
      "Notation doesn't rename an IAM user, and a new user would have none of its keys, groups and policies. Declare a user with another ID and name instead, and move to it.",
  },
  Path: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(512),
      v.regex(
        /^\/([\x21-\x7E]+\/)?$/,
        "Expected a path that starts and ends with / and has no spaces",
      ),
    ),
    default: "/",
  },
  /**
   * The ARN of the managed policy that limits what the user can do. `null`, or
   * no value, means that the user has none, and deploy removes one that was
   * added outside Notation.
   */
  PermissionsBoundary: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(
      v.pipe(
        v.string(),
        v.maxLength(2048),
        v.regex(
          /^arn:[^:]+:iam::[^:]+:policy\//,
          "Expected the ARN of a managed policy",
        ),
      ),
    ),
    default: null,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** Contains the path, so it changes with the path. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  UserId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * An IAM user without a password or access keys. Create fails when a user has
 * the name, and deploy doesn't take it over. IAM refuses to delete a user that
 * still has keys, a password, policies or groups.
 *
 * Follows the blueprint `aws/iam/user` at version 1.0.0.
 */
export const IAMUser = iamUserSchema.defineOperations({
  create: async ({ UserName, Path, PermissionsBoundary, Tags }) => {
    try {
      await iamClient().createUser({
        UserName,
        Path,
        PermissionsBoundary: PermissionsBoundary ?? undefined,
        Tags: tagList(Tags, "Key", "Value"),
      });
    } catch (error) {
      throw createError(error);
    }
  },

  read: async ({ UserName }) => {
    const user = await getUser(UserName);
    return {
      UserName,
      Path: user.Path,
      PermissionsBoundary:
        user.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
      Tags: tagsOfList(user.Tags, "Key", "Value"),
      Arn: user.Arn,
      UserId: user.UserId,
    };
  },

  // The boundary comes first, so that a failure of another call doesn't keep
  // the user from a new limit.
  update: async ({ UserName }, patch, params) => {
    const iam = iamClient();
    try {
      if ("PermissionsBoundary" in patch) {
        await setBoundary(UserName, params.PermissionsBoundary ?? null);
      }
      if ("Path" in patch) {
        // The client's type requires NewUserName, but IAM keeps the name when
        // the request leaves it out.
        await iam.updateUser({
          UserName,
          NewPath: params.Path ?? "/",
        } as UpdateUserInput);
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
    if (!("Tags" in patch)) return;
    const { Tags } = await getUser(UserName);
    try {
      await replaceTags(tagsOfList(Tags, "Key", "Value"), params.Tags ?? {}, {
        untag: (TagKeys) => iam.untagUser({ UserName, TagKeys }),
        tag: (tags) =>
          iam.tagUser({
            UserName,
            Tags: tagList(tags, "Key", "Value") ?? [],
          }),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: ({ UserName }) =>
    confirmDelete(
      iamClient().deleteUser({ UserName }),
      `Delete the password, access keys, MFA devices, certificates, SSH keys, service credentials and inline policies of the user ${UserName}, detach its policies and remove it from its groups, then try again.`,
    ),
});

export type IAMUserInstance = InstanceType<typeof IAMUser>;

/** The client's type says that each user has a boundary, but most have none. */
type User = Omit<GetUserOutput["User"], "PermissionsBoundary"> &
  Partial<Pick<GetUserOutput["User"], "PermissionsBoundary">>;

async function getUser(UserName: string): Promise<User> {
  try {
    return (await iamClient().getUser({ UserName })).User;
  } catch (error) {
    throw readError("IAMUser", error);
  }
}

async function setBoundary(
  UserName: string,
  PermissionsBoundary: string | null,
): Promise<void> {
  const iam = iamClient();
  if (PermissionsBoundary !== null) {
    await iam.putUserPermissionsBoundary({ UserName, PermissionsBoundary });
    return;
  }
  try {
    await iam.deleteUserPermissionsBoundary({ UserName });
  } catch (error) {
    // The boundary can be gone already. If the user is, the next read says so.
    if (matchError(error)?.kind !== "not found") throw error;
  }
}
