// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { UpdateGroupInput } from "@notation/blueprints-aws-iam";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import { confirmDelete, createError, readError } from "./errors";

export type IAMGroupKey = { GroupName: string };

export type IAMGroupUpdateParams = { Path?: string };

export type IAMGroupSchema = {
  Key: IAMGroupKey;
  CreateParams: IAMGroupKey & IAMGroupUpdateParams;
  UpdateParams: IAMGroupUpdateParams;
  ReadResult: { Arn: string; GroupId: string };
};

const iamGroup = resource<IAMGroupSchema>({
  type: "aws/iam/IAMGroup",
  provider: "@notation/aws/resources",
  deletes: false,
  requireCreateResult: true,
  readLagsCreate: true,
});

const iamGroupSchema = iamGroup.defineSchema({
  GroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
    rejectReplace: () =>
      "Notation doesn't rename an IAM group, and a new group would have none of its users. Declare a group with another ID and name instead, and move the users to it.",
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
  /** Contains the path, so it changes with the path. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  GroupId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * An IAM group. Create fails when a group has the name, and deploy doesn't
 * take it over. Deploy doesn't manage the users of the group. IAM refuses to
 * delete a group that has users or policies.
 *
 * Follows the blueprint `aws/iam/group` at version 1.0.0.
 */
export const IAMGroup = iamGroupSchema.defineOperations({
  create: async ({ GroupName, Path }) => {
    try {
      await iamClient().createGroup({ GroupName, Path });
    } catch (error) {
      throw createError(error);
    }
  },

  read: async ({ GroupName }) => {
    try {
      const { Group } = await iamClient().getGroup({ GroupName });
      return {
        GroupName,
        Path: Group.Path,
        Arn: Group.Arn,
        GroupId: Group.GroupId,
      };
    } catch (error) {
      throw readError("IAMGroup", error);
    }
  },

  update: async ({ GroupName }, _patch, { Path }) => {
    // The client's type requires NewGroupName, but IAM keeps the name when
    // the request leaves it out.
    const request = { GroupName, NewPath: Path ?? "/" } as UpdateGroupInput;
    try {
      await iamClient().updateGroup(request);
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: ({ GroupName }) =>
    confirmDelete(
      iamClient().deleteGroup({ GroupName }),
      `Remove all users and policies from the group ${GroupName}, then try again.`,
    ),
});

export type IAMGroupInstance = InstanceType<typeof IAMGroup>;
