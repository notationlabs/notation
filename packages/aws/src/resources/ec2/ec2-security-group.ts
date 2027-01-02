// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource } from "@notation/resource";
import { nameBase } from "src/id";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  createError,
  readOne,
  removeWhenFree,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";

export type EC2SecurityGroupUpdateParams = { Tags?: Record<string, string> };

export type EC2SecurityGroupSchema = {
  Key: { GroupId: string };
  CreateParams: EC2SecurityGroupUpdateParams & {
    GroupName: string;
    Description: string;
    VpcId?: string;
  };
  UpdateParams: EC2SecurityGroupUpdateParams;
  ReadResult: {};
};

const ec2SecurityGroup = resource<EC2SecurityGroupSchema>({
  type: "aws/ec2/EC2SecurityGroup",
  provider: "@notation/aws/resources/ec2",
  // EC2 refuses to delete a group that is in use.
  deletes: "firewall rules of the resources that use it",
  blocksDeleteOf: [EC2Vpc.type],
  readLagsCreate: true,
});

const ec2SecurityGroupSchema = ec2SecurityGroup.defineSchema({
  GroupId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  GroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    // Unique within the VPC. It can't start with sg-.
    physicalName: { maxLength: 255, base: nameBase },
  },
  Description: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  },
  /** The default VPC of the region if it is left out. */
  VpcId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A security group of a VPC. Its rules are resources of their own, except for
 * the rule that allows all outbound traffic, which EC2 adds to each new group.
 * Deploy generates the name, and never takes over an existing group.
 *
 * Follows the blueprint `aws/ec2/security-group` at version 1.1.0.
 */
export const EC2SecurityGroup = ec2SecurityGroupSchema.defineOperations({
  create: async ({ GroupName, Description, VpcId, Tags }, context) => {
    try {
      const { GroupId } = await ec2Client().createSecurityGroup({
        GroupName,
        Description,
        VpcId,
        TagSpecifications: tagSpecifications(Tags, "security-group"),
      });
      return { GroupId };
    } catch (error) {
      if (matchError(error)?.kind === "already exists") {
        throw new Error(
          `A security group named ${GroupName} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the group. Check it in EC2, and delete it only if it is yours.`,
          { cause: error },
        );
      }
      throw createError(error, context);
    }
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key) => {
    const { Tags } = await describe(key.GroupId);
    return { ...key, Tags: tagsOfList(Tags, "Key", "Value") };
  },

  update: async (key, _patch, params) => {
    const { Tags } = await describe(key.GroupId);
    const current = tagsOfList(Tags, "Key", "Value");
    await setTags(key.GroupId, current, params.Tags ?? {});
  },

  delete: (key, _state, context) =>
    removeWhenFree(key.GroupId, context, () =>
      ec2Client().deleteSecurityGroup(key),
    ),
});

export type EC2SecurityGroupInstance = InstanceType<typeof EC2SecurityGroup>;

const describe = (GroupId: string) =>
  readOne("The security group", async () => {
    const { SecurityGroups } = await ec2Client().describeSecurityGroups({
      GroupIds: [GroupId],
    });
    return SecurityGroups;
  });
