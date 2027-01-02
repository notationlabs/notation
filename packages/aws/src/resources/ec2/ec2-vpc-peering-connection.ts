// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  createNew,
  deleteAndWait,
  refuseReplace,
} from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { readOne, setTags, tagsValue } from "src/resources/ec2/shared";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";

export type EC2VpcPeeringConnectionKey = { VpcPeeringConnectionId: string };

export type EC2VpcPeeringConnectionUpdateParams = {
  Tags?: Record<string, string>;
};

export type EC2VpcPeeringConnectionCreateParams =
  EC2VpcPeeringConnectionUpdateParams & {
    VpcId: string;
    PeerVpcId?: string;
    PeerOwnerId?: string;
    PeerRegion?: string;
  };

export type EC2VpcPeeringConnectionReadResult = {};

export type EC2VpcPeeringConnectionSchema = {
  Key: EC2VpcPeeringConnectionKey;
  CreateParams: EC2VpcPeeringConnectionCreateParams;
  UpdateParams: EC2VpcPeeringConnectionUpdateParams;
  ReadResult: EC2VpcPeeringConnectionReadResult;
};

const ec2VpcPeeringConnection = resource<EC2VpcPeeringConnectionSchema>({
  type: "aws/ec2/EC2VpcPeeringConnection",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  readLagsCreate: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
  value: v.string(),
} as const;

const ec2VpcPeeringConnectionSchema = ec2VpcPeeringConnection.defineSchema({
  VpcPeeringConnectionId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The VPC that asks for the connection. */
  VpcId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The VPC whose owner has to accept the connection. */
  PeerVpcId: fixed,
  /** The account of the other VPC, if it is another one. */
  PeerOwnerId: fixed,
  /** The region of the other VPC, if it is another one. */
  PeerRegion: fixed,
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A private connection between two VPCs. Deploy only sends the request, which
 * the owner of the other VPC has to accept. It never takes over a connection
 * that the two VPCs already have.
 *
 * Follows the blueprint `aws/ec2/vpc-peering-connection` at version 1.1.0.
 */
export const EC2VpcPeeringConnection =
  ec2VpcPeeringConnectionSchema.defineOperations({
    create: async ({ Tags, ...params }, context) => {
      // EC2 returns the connection that the VPCs already have, also if it is
      // active.
      const VpcPeeringConnectionId = await createNew(
        `peering connection of ${params.VpcId}`,
        context,
        {
          existing: () => connectionsOf(params.VpcId),
          create: () =>
            ec2Client().createVpcPeeringConnection({
              ...params,
              TagSpecifications: tagSpecifications(
                Tags,
                "vpc-peering-connection",
              ),
            }),
          idOf: ({ VpcPeeringConnection }) =>
            VpcPeeringConnection?.VpcPeeringConnectionId,
        },
      );
      return { VpcPeeringConnectionId };
    },

    // The fixed fields are left out, because EC2 can't change them.
    read: async (key) => {
      const { Tags } = await describe(key.VpcPeeringConnectionId);
      return { ...key, Tags: tagsOfList(Tags, "Key", "Value") };
    },

    update: async (key, _patch, params) => {
      const { Tags } = await describe(key.VpcPeeringConnectionId);
      const current = tagsOfList(Tags, "Key", "Value");
      await setTags(key.VpcPeeringConnectionId, current, params.Tags ?? {});
    },

    // EC2 refuses to delete a connection that the other owner has rejected.
    delete: (key, _state, context) =>
      deleteAndWait(key.VpcPeeringConnectionId, context, {
        send: () => ec2Client().deleteVpcPeeringConnection(key),
        read: () => describe(key.VpcPeeringConnectionId),
      }),

    rejectChange: refuseReplace(
      "Replacing this peering connection would cut off the traffic between the VPCs until the owner of the other VPC accepts a new request. Declare another connection with its own ID, move the routes to it, then remove this one.",
    ),
  });

export type EC2VpcPeeringConnectionInstance = InstanceType<
  typeof EC2VpcPeeringConnection
>;

// EC2 still lists these for a while.
const ENDED = ["deleted", "rejected", "failed", "expired"];

async function describe(id: string) {
  const connection = await readOne("The peering connection", async () => {
    const { VpcPeeringConnections } =
      await ec2Client().describeVpcPeeringConnections({
        VpcPeeringConnectionIds: [id],
      });
    return VpcPeeringConnections;
  });
  const { Code = "", Message } = connection.Status ?? {};
  if (ENDED.includes(Code)) {
    throw new ResourceNotFoundError(
      `The peering connection ${id} is ${Code}${Message ? `: ${Message}` : ""}`,
    );
  }
  return connection;
}

/** Returns the IDs of the connections that a VPC has asked for. */
async function connectionsOf(VpcId: string): Promise<string[]> {
  const ids: string[] = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await ec2Client().describeVpcPeeringConnections({
      Filters: [{ Name: "requester-vpc-info.vpc-id", Values: [VpcId] }],
      NextToken,
    });
    for (const { VpcPeeringConnectionId } of page.VpcPeeringConnections ?? []) {
      if (VpcPeeringConnectionId) ids.push(VpcPeeringConnectionId);
    }
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The peering connections returned a page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return ids;
}
