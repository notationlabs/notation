// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  createError,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

export type EC2ElasticIpSchema = {
  Key: { AllocationId: string };
  CreateParams: {
    PublicIpv4Pool?: string;
    NetworkBorderGroup?: string;
    CustomerOwnedIpv4Pool?: string;
    IpamPoolId?: string;
    Tags?: Tags;
  };
  UpdateParams: { Tags?: Tags };
  ReadResult: {
    PublicIp: string;
    CarrierIp?: string;
    CustomerOwnedIp?: string;
  };
};

const ec2ElasticIp = resource<EC2ElasticIpSchema>({
  type: "aws/ec2/EC2ElasticIp",
  provider: "@notation/aws/resources/ec2",
  deletes: "IP address",
  readLagsCreate: true,
  untested: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
  value: v.string(),
} as const;

const address = {
  propertyType: "computed",
  presence: "optional",
  immutable: true,
  value: v.string(),
} as const;

const ec2ElasticIpSchema = ec2ElasticIp.defineSchema({
  AllocationId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The ID of a pool of addresses that you own. */
  PublicIpv4Pool: fixed,
  /** The zones that AWS advertises the address from. */
  NetworkBorderGroup: fixed,
  CustomerOwnedIpv4Pool: fixed,
  IpamPoolId: fixed,
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  PublicIp: { ...address, presence: "required" },
  CarrierIp: address,
  CustomerOwnedIp: address,
} as const);

/**
 * An elastic IP: a public IPv4 address that stays yours until you release it.
 * AWS charges for it. Deploy doesn't associate it with anything, and doesn't
 * release it while it is associated.
 *
 * Follows the blueprint `aws/ec2/elastic-ip` at version 1.1.0.
 */
export const EC2ElasticIp = ec2ElasticIpSchema.defineOperations({
  // EC2 takes no client token here. If the answer gets lost, the create fails
  // with an unknown outcome, because another attempt could make a second one.
  create: async (params, context) => {
    try {
      const { AllocationId } = await ec2Client().allocateAddress({
        Domain: "vpc",
        PublicIpv4Pool: params.PublicIpv4Pool,
        NetworkBorderGroup: params.NetworkBorderGroup,
        CustomerOwnedIpv4Pool: params.CustomerOwnedIpv4Pool,
        IpamPoolId: params.IpamPoolId,
        TagSpecifications: tagSpecifications(params.Tags, "elastic-ip"),
      });
      return { AllocationId };
    } catch (error) {
      throw createError(error, context);
    }
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key) => {
    const found = await describe(key.AllocationId);
    return {
      ...key,
      PublicIp: found.PublicIp,
      CarrierIp: found.CarrierIp,
      CustomerOwnedIp: found.CustomerOwnedIp,
      Tags: tagsOfList(found.Tags, "Key", "Value"),
    };
  },

  update: async (key, _patch, params) => {
    const { Tags } = await describe(key.AllocationId);
    const current = tagsOfList(Tags, "Key", "Value");
    await setTags(key.AllocationId, current, params.Tags ?? {});
  },

  delete: ({ AllocationId }) =>
    remove(async () => {
      const { Addresses } = await ec2Client().describeAddresses({
        AllocationIds: [AllocationId],
      });
      const found = Addresses?.[0];
      if (!found) return;
      // In a default VPC, a release would also cut off what uses the address.
      if (found.AssociationId) {
        throw new Error(
          `The elastic IP ${found.PublicIp} is still associated with ${found.InstanceId || found.NetworkInterfaceId || "a network interface"}. Disassociate it before you delete it.`,
        );
      }
      await ec2Client().releaseAddress({
        AllocationId,
        // EC2 reports an address as not found in another group.
        NetworkBorderGroup: found.NetworkBorderGroup,
      });
    }),
});

export type EC2ElasticIpInstance = InstanceType<typeof EC2ElasticIp>;

const describe = (AllocationId: string) =>
  readOne("The elastic IP", async () => {
    const { Addresses } = await ec2Client().describeAddresses({
      AllocationIds: [AllocationId],
    });
    return Addresses;
  });
