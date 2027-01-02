// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  createNew,
  deleteAndWait,
  refuseReplace,
} from "src/resources/ec2/changes";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import { readOne } from "src/resources/ec2/shared";
import { checkState } from "src/resources/utils/wait";

type Key = { VpcId: string; AssociationId: string };

export type EC2VpcCidrBlockAssociationCreateParams = {
  VpcId: string;
  CidrBlock?: string;
  Ipv4IpamPoolId?: string;
  Ipv4NetmaskLength?: number;
  AmazonProvidedIpv6CidrBlock?: boolean;
  Ipv6CidrBlock?: string;
  Ipv6CidrBlockNetworkBorderGroup?: string;
  Ipv6IpamPoolId?: string;
  Ipv6NetmaskLength?: number;
  Ipv6Pool?: string;
};

export type EC2VpcCidrBlockAssociationSchema = {
  Key: Key;
  CreateParams: EC2VpcCidrBlockAssociationCreateParams;
  UpdateParams: {};
  ReadResult: { AssociatedCidrBlock?: string };
};

const ec2VpcCidrBlockAssociation = resource<EC2VpcCidrBlockAssociationSchema>({
  type: "aws/ec2/EC2VpcCidrBlockAssociation",
  provider: "@notation/aws/resources/ec2",
  deletes: ({ CidrBlock, Ipv6CidrBlock }) =>
    CidrBlock || Ipv6CidrBlock ? false : "the address range that AWS chose",
  // EC2 removes the ranges with their VPC.
  blocksDeleteOf: [EC2Vpc.type],
  readLagsCreate: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;
const netmask = (max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(max));

const ec2VpcCidrBlockAssociationSchema =
  ec2VpcCidrBlockAssociation.defineSchema({
    AssociationId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    VpcId: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.string(),
    },
    /** An IPv4 range, from /16 to /28. */
    CidrBlock: { ...fixed, value: ipv4Cidr },
    /** The IPAM pool to take an IPv4 range from. */
    Ipv4IpamPoolId: { ...fixed, value: v.string() },
    Ipv4NetmaskLength: { ...fixed, value: netmask(32) },
    /** Asks Amazon for an IPv6 range with a /56 prefix. */
    AmazonProvidedIpv6CidrBlock: { ...fixed, value: v.literal(true) },
    /** An IPv6 range of your own, from `Ipv6Pool` or `Ipv6IpamPoolId`. */
    Ipv6CidrBlock: { ...fixed, value: ipv6Cidr },
    Ipv6CidrBlockNetworkBorderGroup: { ...fixed, value: v.string() },
    /** The IPAM pool to take an IPv6 range from. */
    Ipv6IpamPoolId: { ...fixed, value: v.string() },
    Ipv6NetmaskLength: { ...fixed, value: netmask(128) },
    Ipv6Pool: { ...fixed, value: v.string() },
    /** The range that the VPC got. */
    AssociatedCidrBlock: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * One more range of addresses for a VPC, either IPv4 or IPv6. Deploy never
 * takes over a range that the VPC already has.
 *
 * Follows the blueprint `aws/ec2/vpc-cidr-block-association` at version 1.1.0.
 */
export const EC2VpcCidrBlockAssociation =
  ec2VpcCidrBlockAssociationSchema.defineOperations({
    create: async (params, context) => {
      const AssociationId = await createNew(
        `CIDR block association of ${params.VpcId}`,
        context,
        {
          existing: async () =>
            (await associations(params.VpcId)).map(({ id }) => id),
          create: () => ec2Client().associateVpcCidrBlock(params),
          // The answer has the range under the member of its address family.
          idOf: (created) =>
            created.CidrBlockAssociation?.AssociationId ??
            created.Ipv6CidrBlockAssociation?.AssociationId,
        },
      );
      return { AssociationId };
    },

    read: async (key, context) => {
      const { range, state, message } = await describe(key);
      if (state === "failed") {
        throw new Error(
          `EC2 couldn't add the range to ${key.VpcId}${message ? `: ${message}` : ""}. Correct the cause, and remove the failed association in EC2 before you deploy again.`,
        );
      }
      checkState(
        key.AssociationId,
        state,
        { changing: ["associating", "disassociating", "failing"], failed: [] },
        context,
      );
      return { ...key, AssociatedCidrBlock: range };
    },

    delete: (key, _state, context) =>
      deleteAndWait(key.AssociationId, context, {
        send: () =>
          ec2Client().disassociateVpcCidrBlock({
            AssociationId: key.AssociationId,
          }),
        read: () => describe(key),
      }),

    rejectChange: refuseReplace(
      "Replacing this association would take its addresses from the VPC. Declare another association with its own ID, move what uses the addresses, then remove this one.",
    ),

    deriveParams: ({ config }) => {
      const has = (names: readonly (keyof typeof config)[]) =>
        names.filter((name) => config[name] !== undefined);
      const [v4, v6] = [has(IPV4), has(IPV6)];
      if ((v4.length === 0) === (v6.length === 0)) {
        throw new Error(
          "Set either an IPv4 range or an IPv6 range. Declare another association for the other one.",
        );
      }
      if (has(SOURCES).length === 0) {
        throw new Error(
          `${[...v4, ...v6].join(" and ")} needs a range or a pool, such as CidrBlock or Ipv4IpamPoolId.`,
        );
      }
      return {};
    },
  });

export type EC2VpcCidrBlockAssociationInstance = InstanceType<
  typeof EC2VpcCidrBlockAssociation
>;

const IPV4 = ["CidrBlock", "Ipv4IpamPoolId", "Ipv4NetmaskLength"] as const;
const IPV6 = [
  "AmazonProvidedIpv6CidrBlock",
  "Ipv6CidrBlock",
  "Ipv6CidrBlockNetworkBorderGroup",
  "Ipv6IpamPoolId",
  "Ipv6NetmaskLength",
  "Ipv6Pool",
] as const;
const SOURCES = [
  "CidrBlock",
  "Ipv4IpamPoolId",
  "AmazonProvidedIpv6CidrBlock",
  "Ipv6CidrBlock",
  "Ipv6IpamPoolId",
  "Ipv6Pool",
] as const;

/** The ranges of a VPC, in both address families. */
async function associations(VpcId: string) {
  const vpc = await readOne("The VPC", async () => {
    const { Vpcs } = await ec2Client().describeVpcs({ VpcIds: [VpcId] });
    return Vpcs;
  });
  return [
    ...(vpc.CidrBlockAssociationSet ?? []).map((entry) => ({
      id: entry.AssociationId,
      range: entry.CidrBlock,
      state: entry.CidrBlockState?.State,
      message: entry.CidrBlockState?.StatusMessage,
    })),
    ...(vpc.Ipv6CidrBlockAssociationSet ?? []).map((entry) => ({
      id: entry.AssociationId,
      range: entry.Ipv6CidrBlock,
      state: entry.Ipv6CidrBlockState?.State,
      message: entry.Ipv6CidrBlockState?.StatusMessage,
    })),
  ];
}

async function describe({ VpcId, AssociationId }: Key) {
  const entry = (await associations(VpcId)).find(
    ({ id }) => id === AssociationId,
  );
  if (!entry || entry.state === "disassociated") {
    throw new ResourceNotFoundError("The CIDR block association was not found");
  }
  return entry;
}
