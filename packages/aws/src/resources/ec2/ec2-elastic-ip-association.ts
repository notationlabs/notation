// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2ElasticIp } from "src/resources/ec2/ec2-elastic-ip";
import {
  createSent,
  deleteAndWait,
  isFound,
  readNeeded,
  readOne,
  readOrMissing,
} from "src/resources/ec2/shared";
import { isSet } from "src/resources/utils/is-set";
import { keepContext } from "src/resources/utils/wait";

export type EC2ElasticIpAssociationCreateParams = {
  AllocationId: string;
  InstanceId?: string;
  NetworkInterfaceId?: string;
  PrivateIpAddress?: string;
};

export type EC2ElasticIpAssociationSchema = {
  Key: { AssociationId: string };
  CreateParams: EC2ElasticIpAssociationCreateParams;
  UpdateParams: {};
  ReadResult: { PublicIp?: string };
};

const ec2ElasticIpAssociation = resource<EC2ElasticIpAssociationSchema>({
  type: "aws/ec2/EC2ElasticIpAssociation",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 refuses to release an address that is still associated.
  blocksDeleteOf: [EC2ElasticIp.type],
  readLagsCreate: true,
  untested: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
  value: v.string(),
} as const;

const ec2ElasticIpAssociationSchema = ec2ElasticIpAssociation.defineSchema({
  AssociationId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The `AllocationId` of the elastic IP. */
  AllocationId: { ...fixed, presence: "required" },
  /** An instance with one network interface. Either this or an interface. */
  InstanceId: fixed,
  NetworkInterfaceId: fixed,
  /** The primary private address of the interface if it is left out. */
  PrivateIpAddress: fixed,
  PublicIp: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Gives an elastic IP to an instance or a network interface. Deploy never moves
 * an address that is in use, and never takes away an elastic IP that the
 * instance or the interface already has.
 *
 * Follows the blueprint `aws/ec2/elastic-ip-association` at version 1.1.0.
 */
export const EC2ElasticIpAssociation =
  ec2ElasticIpAssociationSchema.defineOperations({
    create: (params, context) =>
      keepContext(context, async () => {
        const address = await readNeeded(context, () =>
          readOne("The elastic IP", async () => {
            const { Addresses } = await ec2Client().describeAddresses({
              AllocationIds: [params.AllocationId],
            });
            return Addresses;
          }),
        );
        if (address.AssociationId) {
          // An earlier attempt found the address free, and got no answer.
          if (context?.sent && isTarget(address, params)) {
            return { AssociationId: address.AssociationId };
          }
          throw new Error(
            `The elastic IP ${address.PublicIp} is already associated with ${targetOf(address)}, and Notation doesn't move it. Disassociate it in EC2 if you want to deploy this association.`,
          );
        }
        await refuseOccupied(params);
        const { AssociationId } = await createSent(context, () =>
          ec2Client().associateAddress({
            ...params,
            // Otherwise, EC2 takes the address from whatever uses it.
            AllowReassociation: false,
          }),
        );
        if (!AssociationId) {
          throw new Error(
            "EC2 returned no ID for the association. Check the elastic IP before you deploy again.",
          );
        }
        return { AssociationId };
      }),

    // The fixed fields are left out, because EC2 can't change them.
    read: async (key) => {
      const { PublicIp } = await describe(key.AssociationId);
      return { ...key, PublicIp };
    },

    delete: ({ AssociationId }, _state, context) =>
      deleteAndWait(`the association ${AssociationId}`, context, {
        delete: () => ec2Client().disassociateAddress({ AssociationId }),
        exists: () => isFound(() => describe(AssociationId)),
      }),

    deriveParams: ({ config }) => {
      if (isSet(config, "InstanceId") === isSet(config, "NetworkInterfaceId")) {
        throw new Error("Set either InstanceId or NetworkInterfaceId.");
      }
      return {};
    },
  });

export type EC2ElasticIpAssociationInstance = InstanceType<
  typeof EC2ElasticIpAssociation
>;

type Target = Omit<EC2ElasticIpAssociationCreateParams, "AllocationId">;

const targetOf = ({ InstanceId, NetworkInterfaceId }: Target) =>
  InstanceId || NetworkInterfaceId || "another resource";

const isTarget = (address: Target, wanted: Target) =>
  (["InstanceId", "NetworkInterfaceId", "PrivateIpAddress"] as const).every(
    (name) => wanted[name] === undefined || wanted[name] === address[name],
  );

/**
 * EC2 takes away the elastic IP that the target already has, even if it may not
 * move the new one. So this refuses such a target.
 */
async function refuseOccupied(target: Target): Promise<void> {
  const filters = {
    "instance-id": target.InstanceId,
    "network-interface-id": target.NetworkInterfaceId,
    "private-ip-address": target.PrivateIpAddress,
  };
  const { Addresses } = await readOrMissing("The elastic IP", () =>
    ec2Client().describeAddresses({
      Filters: Object.entries(filters).flatMap(([Name, value]) =>
        value === undefined ? [] : [{ Name, Values: [value] }],
      ),
    }),
  );
  const used = Addresses?.find(({ AssociationId }) => AssociationId);
  if (!used) return;
  throw new Error(
    `${targetOf(target)} already has the elastic IP ${used.PublicIp}, which EC2 could take away. Disassociate that one first.${
      target.PrivateIpAddress
        ? ""
        : " If it belongs to another private address, set PrivateIpAddress to the one that should get the new elastic IP."
    }`,
  );
}

async function describe(AssociationId: string) {
  const { Addresses } = await readOrMissing("The association", () =>
    ec2Client().describeAddresses({
      Filters: [{ Name: "association-id", Values: [AssociationId] }],
    }),
  );
  const address = Addresses?.find(
    (entry) => entry.AssociationId === AssociationId,
  );
  if (!address) {
    throw new ResourceNotFoundError(
      `The association ${AssociationId} was not found`,
    );
  }
  return address;
}
