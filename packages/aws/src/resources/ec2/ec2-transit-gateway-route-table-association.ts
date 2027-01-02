// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2TransitGatewayRouteTable } from "src/resources/ec2/ec2-transit-gateway-route-table";
import {
  createSent,
  deleteAndWait,
  isFound,
  readNeeded,
  readOrMissing,
} from "src/resources/ec2/shared";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";

export type EC2TransitGatewayRouteTableAssociationKey = {
  TransitGatewayRouteTableId: string;
  TransitGatewayAttachmentId: string;
};

export type EC2TransitGatewayRouteTableAssociationSchema = {
  Key: EC2TransitGatewayRouteTableAssociationKey;
  CreateParams: EC2TransitGatewayRouteTableAssociationKey;
  UpdateParams: {};
  ReadResult: {};
};

const ec2TransitGatewayRouteTableAssociation =
  resource<EC2TransitGatewayRouteTableAssociationSchema>({
    type: "aws/ec2/EC2TransitGatewayRouteTableAssociation",
    provider: "@notation/aws/resources/ec2",
    deletes: false,
    // EC2 refuses to delete a route table that has attachments.
    blocksDeleteOf: [EC2TransitGatewayRouteTable.type],
    requireCreateResult: true,
    readLagsCreate: true,
    untested: true,
  });

const key = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
} as const;

const ec2TransitGatewayRouteTableAssociationSchema =
  ec2TransitGatewayRouteTableAssociation.defineSchema({
    TransitGatewayRouteTableId: { ...key, secondaryKey: true },
    TransitGatewayAttachmentId: { ...key, primaryKey: true },
  } as const);

/**
 * The route table that a transit gateway uses for the traffic that comes from
 * an attachment. An attachment has one at most, so deploy refuses an attachment
 * that already has one, such as the default table of the transit gateway.
 *
 * Follows the blueprint `aws/ec2/transit-gateway-route-table-association` at
 * version 1.1.0.
 */
export const EC2TransitGatewayRouteTableAssociation =
  ec2TransitGatewayRouteTableAssociationSchema.defineOperations({
    create: (params, context) =>
      keepContext(context, async () => {
        const { TransitGatewayAttachmentId: attachment } = params;
        const current = await readNeeded(context, () =>
          associationOf(attachment),
        );
        if (current?.State === "disassociating") {
          throw waiting(`${attachment} to leave its route table`, context);
        }
        if (current) {
          // An earlier attempt found no association, and got no answer.
          if (context?.sent && isTable(current, params)) return;
          throw new Error(
            `${attachment} is already associated with ${current.TransitGatewayRouteTableId ?? current.TransitGatewayPolicyTableId ?? "another table"}, and Notation can't confirm that this deployment chose it. Disassociate it in EC2 if you want to deploy this association.`,
          );
        }
        await createSent(context, () =>
          ec2Client().associateTransitGatewayRouteTable(params),
        );
      }),

    read: async (key, context) => {
      const { State } = await describe(key);
      checkState(
        `the route table of ${key.TransitGatewayAttachmentId}`,
        State,
        { changing: ["associating", "disassociating"], failed: [] },
        context,
      );
      return key;
    },

    delete: (key, _state, context) =>
      deleteAndWait(
        `the association of ${key.TransitGatewayAttachmentId}`,
        context,
        {
          delete: async () => {
            // The blueprint has no error for an association that is gone.
            const current = await associationOf(key.TransitGatewayAttachmentId);
            if (!current || !isTable(current, key)) return;
            if (current.State === "disassociating") return;
            await ec2Client().disassociateTransitGatewayRouteTable(key);
          },
          exists: () => isFound(() => describe(key)),
        },
      ),
  });

export type EC2TransitGatewayRouteTableAssociationInstance = InstanceType<
  typeof EC2TransitGatewayRouteTableAssociation
>;

type Association = {
  TransitGatewayRouteTableId?: string;
  TransitGatewayPolicyTableId?: string;
  State?: string;
};

const isTable = (
  association: Association,
  key: EC2TransitGatewayRouteTableAssociationKey,
) => association.TransitGatewayRouteTableId === key.TransitGatewayRouteTableId;

/**
 * Returns the association of an attachment with any table. The attachment shows
 * it whatever table it is, and a filter gives an empty list instead of an
 * error for an attachment that doesn't exist.
 */
async function associationOf(id: string): Promise<Association | undefined> {
  const { TransitGatewayAttachments } = await readOrMissing(
    "The attachment",
    () =>
      ec2Client().describeTransitGatewayAttachments({
        Filters: [{ Name: "transit-gateway-attachment-id", Values: [id] }],
      }),
  );
  const attachment = TransitGatewayAttachments?.find(
    (entry) => entry.TransitGatewayAttachmentId === id,
  );
  if (!attachment) {
    throw new ResourceNotFoundError(`The attachment ${id} was not found`);
  }
  const association: Association | undefined = attachment.Association;
  return association?.State && association.State !== "disassociated"
    ? association
    : undefined;
}

async function describe(key: EC2TransitGatewayRouteTableAssociationKey) {
  const association = await associationOf(key.TransitGatewayAttachmentId);
  if (!association || !isTable(association, key)) {
    throw new ResourceNotFoundError("The association was not found");
  }
  return association;
}
