// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2RouteTable } from "src/resources/ec2/ec2-route-table";
import { EC2Subnet } from "src/resources/ec2/ec2-subnet";
import { createError, readOne, remove } from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { checkState } from "src/resources/utils/wait";

export type EC2RouteTableAssociationSchema = {
  Key: { SubnetId: string };
  CreateParams: { SubnetId: string; RouteTableId: string };
  UpdateParams: { RouteTableId: string };
  ReadResult: { AssociationId: string };
};

const ec2RouteTableAssociation = resource<EC2RouteTableAssociationSchema>({
  type: "aws/ec2/EC2RouteTableAssociation",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 refuses to delete a route table that a subnet uses.
  blocksDeleteOf: [EC2RouteTable.type, EC2Subnet.type],
  requireCreateResult: true,
  readLagsCreate: true,
});

const ec2RouteTableAssociationSchema = ec2RouteTableAssociation.defineSchema({
  // A subnet has at most one association. EC2 gives it a new ID when its route
  // table changes, so that ID can't be the key.
  SubnetId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.string(),
  },
  RouteTableId: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** Changes with the route table. */
  AssociationId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * The route table that a subnet uses. Without one, a subnet uses the main
 * route table of its VPC. Deploy refuses a subnet that already has one.
 *
 * Follows the blueprint `aws/ec2/route-table-association` at version 1.1.0.
 */
export const EC2RouteTableAssociation =
  ec2RouteTableAssociationSchema.defineOperations({
    create: async ({ SubnetId, RouteTableId }, context) => {
      // EC2 doesn't say that it refuses a table that the subnet already uses.
      const existing = await findAssociation(SubnetId);
      if (existing) {
        throw new Error(
          `${SubnetId} already uses the route table ${existing.RouteTableId}, and Notation can't confirm that this deployment chose it. Disassociate it in EC2 if you want to deploy this one.`,
        );
      }
      try {
        await ec2Client().associateRouteTable({ SubnetId, RouteTableId });
      } catch (error) {
        throw createError(error, context);
      }
    },

    read: async (key, context) => {
      const association = await findAssociation(key.SubnetId);
      if (!association) {
        throw new ResourceNotFoundError("The association was not found");
      }
      checkState(
        `the route table of ${key.SubnetId}`,
        association.AssociationState?.State,
        { changing: ["associating", "disassociating"], failed: ["failed"] },
        context,
      );
      return {
        ...key,
        RouteTableId: association.RouteTableId,
        AssociationId: association.RouteTableAssociationId,
      };
    },

    update: async (key, _patch, { RouteTableId }) => {
      const association = await findAssociation(key.SubnetId);
      if (!association) {
        throw new ResourceNotFoundError("The association was not found");
      }
      // An earlier attempt whose reply was lost can have made the change.
      if (association.RouteTableId === RouteTableId) return;
      try {
        await ec2Client().replaceRouteTableAssociation({
          AssociationId: association.RouteTableAssociationId,
          RouteTableId,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      const association = await findAssociation(key.SubnetId);
      if (!association) return;
      await remove(() =>
        ec2Client().disassociateRouteTable({
          AssociationId: association.RouteTableAssociationId,
        }),
      );
    },
  });

export type EC2RouteTableAssociationInstance = InstanceType<
  typeof EC2RouteTableAssociation
>;

/** Finds the subnet's own association. The main route table has none for it. */
async function findAssociation(SubnetId: string) {
  let table;
  try {
    table = await readOne("The route table", async () => {
      const { RouteTables } = await ec2Client().describeRouteTables({
        Filters: [{ Name: "association.subnet-id", Values: [SubnetId] }],
      });
      return RouteTables;
    });
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
  return table.Associations?.find(
    (association) =>
      association.SubnetId === SubnetId &&
      association.AssociationState?.State !== "disassociated",
  );
}
