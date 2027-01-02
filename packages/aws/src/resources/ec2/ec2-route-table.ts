// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  createError,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";

export type EC2RouteTableUpdateParams = { Tags?: Record<string, string> };

export type EC2RouteTableSchema = {
  Key: { RouteTableId: string };
  CreateParams: EC2RouteTableUpdateParams & { VpcId: string };
  UpdateParams: EC2RouteTableUpdateParams;
  ReadResult: {};
};

const ec2RouteTable = resource<EC2RouteTableSchema>({
  type: "aws/ec2/EC2RouteTable",
  provider: "@notation/aws/resources/ec2",
  deletes: "routes of its subnets",
  blocksDeleteOf: [EC2Vpc.type],
  readLagsCreate: true,
});

const ec2RouteTableSchema = ec2RouteTable.defineSchema({
  RouteTableId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  VpcId: {
    propertyType: "param",
    presence: "required",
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
 * A route table of a VPC. Its routes and the subnets that use it are resources
 * of their own. Deploy never takes over an existing table.
 *
 * Follows the blueprint `aws/ec2/route-table` at version 1.1.0.
 */
export const EC2RouteTable = ec2RouteTableSchema.defineOperations({
  create: async ({ VpcId, Tags }, context) => {
    try {
      const { RouteTable } = await ec2Client().createRouteTable({
        VpcId,
        TagSpecifications: tagSpecifications(Tags, "route-table"),
      });
      return { RouteTableId: RouteTable.RouteTableId };
    } catch (error) {
      throw createError(error, context);
    }
  },

  read: async (key) => {
    const { Tags } = await describe(key.RouteTableId);
    return { ...key, Tags: tagsOfList(Tags, "Key", "Value") };
  },

  update: async (key, _patch, params) => {
    const { Tags } = await describe(key.RouteTableId);
    const current = tagsOfList(Tags, "Key", "Value");
    await setTags(key.RouteTableId, current, params.Tags ?? {});
  },

  delete: (key) => remove(() => ec2Client().deleteRouteTable(key)),
});

export type EC2RouteTableInstance = InstanceType<typeof EC2RouteTable>;

const describe = (RouteTableId: string) =>
  readOne("The route table", async () => {
    const { RouteTables } = await ec2Client().describeRouteTables({
      RouteTableIds: [RouteTableId],
    });
    return RouteTables;
  });
