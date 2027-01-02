// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  configureNew,
  createdId,
  createError,
  ipv6ReplaceReason,
  readOne,
  removeWhenFree,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";
import { checkState, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/subnet"),
  )
).values;

type EC2SubnetAttributes = {
  MapPublicIpOnLaunch?: boolean;
  AssignIpv6AddressOnCreation?: boolean;
  EnableDns64?: boolean;
  PrivateDnsHostnameTypeOnLaunch?: "ip-name" | "resource-name";
  EnableResourceNameDnsARecordOnLaunch?: boolean;
  EnableResourceNameDnsAAAARecordOnLaunch?: boolean;
};

export type EC2SubnetUpdateParams = EC2SubnetAttributes & {
  Tags?: Record<string, string>;
};

export type EC2SubnetCreateParams = EC2SubnetUpdateParams & {
  VpcId: string;
  CidrBlock?: string;
  AvailabilityZone?: string;
  AvailabilityZoneId?: string;
  Ipv4IpamPoolId?: string;
  Ipv4NetmaskLength?: number;
  Ipv6CidrBlock?: string;
  Ipv6IpamPoolId?: string;
  Ipv6NetmaskLength?: number;
};

export type EC2SubnetSchema = {
  Key: { SubnetId: string };
  CreateParams: EC2SubnetCreateParams;
  UpdateParams: EC2SubnetUpdateParams;
  ReadResult: {};
};

const ec2Subnet = resource<EC2SubnetSchema>({
  type: "aws/ec2/EC2Subnet",
  provider: "@notation/aws/resources/ec2",
  // EC2 refuses to delete a subnet that is in use.
  deletes: "subnet that other resources run in",
  blocksDeleteOf: [EC2Vpc.type],
  readLagsCreate: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;

const flag = {
  propertyType: "param",
  presence: "optional",
  value: v.boolean(),
  default: false,
} as const;

const ec2SubnetSchema = ec2Subnet.defineSchema({
  SubnetId: {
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
  /** An IPv4 range within that of the VPC, from /16 to /28. */
  CidrBlock: { ...fixed, value: v.string() },
  /** The zone, such as `eu-west-2a`. EC2 chooses one if it is left out. */
  AvailabilityZone: { ...fixed, value: v.string() },
  AvailabilityZoneId: { ...fixed, value: v.string() },
  Ipv4IpamPoolId: { ...fixed, value: v.string() },
  Ipv4NetmaskLength: { ...fixed, value: v.pipe(v.number(), v.integer()) },
  Ipv6CidrBlock: { ...fixed, value: v.string() },
  Ipv6IpamPoolId: { ...fixed, value: v.string() },
  Ipv6NetmaskLength: { ...fixed, value: v.pipe(v.number(), v.integer()) },
  /** Whether instances get a public IPv4 address, which AWS charges for. */
  MapPublicIpOnLaunch: flag,
  /** Needs an IPv6 range. */
  AssignIpv6AddressOnCreation: flag,
  /** Whether DNS gives IPv6 addresses for services that only have IPv4. */
  EnableDns64: flag,
  PrivateDnsHostnameTypeOnLaunch: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PrivateDnsHostnameTypeOnLaunch),
    default: "ip-name",
  },
  EnableResourceNameDnsARecordOnLaunch: flag,
  EnableResourceNameDnsAAAARecordOnLaunch: flag,
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

const ATTRIBUTES = [
  "MapPublicIpOnLaunch",
  "AssignIpv6AddressOnCreation",
  "EnableDns64",
  "PrivateDnsHostnameTypeOnLaunch",
  "EnableResourceNameDnsARecordOnLaunch",
  "EnableResourceNameDnsAAAARecordOnLaunch",
] as const satisfies (keyof EC2SubnetAttributes)[];

/**
 * A subnet of a VPC. Deploy never takes over an existing subnet. It can't
 * manage subnets with only IPv6, or those on an Outpost.
 *
 * Follows the blueprint `aws/ec2/subnet` at version 1.1.0.
 */
export const EC2Subnet = ec2SubnetSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    let SubnetId = createdId(context);
    if (!SubnetId) {
      try {
        const { Subnet } = await ec2.createSubnet({
          VpcId: params.VpcId,
          CidrBlock: params.CidrBlock,
          AvailabilityZone: params.AvailabilityZone,
          AvailabilityZoneId: params.AvailabilityZoneId,
          Ipv4IpamPoolId: params.Ipv4IpamPoolId,
          Ipv4NetmaskLength: params.Ipv4NetmaskLength,
          Ipv6CidrBlock: params.Ipv6CidrBlock,
          Ipv6IpamPoolId: params.Ipv6IpamPoolId,
          Ipv6NetmaskLength: params.Ipv6NetmaskLength,
          TagSpecifications: tagSpecifications(params.Tags, "subnet"),
        });
        SubnetId = Subnet.SubnetId;
      } catch (error) {
        throw createError(error, context);
      }
    }
    const id = SubnetId;
    await configureNew(id, context, {
      configure: async () => {
        // EC2 assigns IPv6 addresses only once the subnet has its IPv6 range.
        if (params.AssignIpv6AddressOnCreation) {
          const { Ipv6CidrBlockAssociationSet } = await describe(id);
          const states = (Ipv6CidrBlockAssociationSet ?? []).map(
            (association) => association.Ipv6CidrBlockState.State,
          );
          if (states.includes("associating")) {
            throw waiting(`the IPv6 range of ${id}`, context);
          }
        }
        await setAttributes(id, params);
      },
      delete: () => ec2.deleteSubnet({ SubnetId: id }),
    });
    return { SubnetId: id };
  },

  read: async (key, context) => {
    const subnet = await describe(key.SubnetId);
    checkState(
      key.SubnetId,
      subnet.State,
      {
        changing: ["pending"],
        failed: ["failed", "failed-insufficient-capacity"],
      },
      context,
    );
    const dns = subnet.PrivateDnsNameOptionsOnLaunch;
    return {
      ...key,
      MapPublicIpOnLaunch: subnet.MapPublicIpOnLaunch,
      AssignIpv6AddressOnCreation: subnet.AssignIpv6AddressOnCreation,
      EnableDns64: subnet.EnableDns64,
      PrivateDnsHostnameTypeOnLaunch: dns?.HostnameType,
      EnableResourceNameDnsARecordOnLaunch: dns?.EnableResourceNameDnsARecord,
      EnableResourceNameDnsAAAARecordOnLaunch:
        dns?.EnableResourceNameDnsAAAARecord,
      Tags: tagsOfList(subnet.Tags, "Key", "Value"),
    };
  },

  update: async (key, patch, params) => {
    try {
      await setAttributes(key.SubnetId, patch);
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const { Tags } = await describe(key.SubnetId);
      const current = tagsOfList(Tags, "Key", "Value");
      await setTags(key.SubnetId, current, params.Tags ?? {});
    }
  },

  delete: (key, _state, context) =>
    removeWhenFree(key.SubnetId, context, () => ec2Client().deleteSubnet(key)),

  rejectChange: (previous, desired, context) =>
    ipv6ReplaceReason("subnet", previous, desired, context, {
      ipv6: ["Ipv6CidrBlock", "Ipv6IpamPoolId", "Ipv6NetmaskLength"],
      others: [
        "VpcId",
        "CidrBlock",
        "AvailabilityZone",
        "AvailabilityZoneId",
        "Ipv4IpamPoolId",
        "Ipv4NetmaskLength",
      ],
    }),
});

export type EC2SubnetInstance = InstanceType<typeof EC2Subnet>;

const describe = (SubnetId: string) =>
  readOne("The subnet", async () => {
    const { Subnets } = await ec2Client().describeSubnets({
      SubnetIds: [SubnetId],
    });
    return Subnets;
  });

/** Sets the attributes that `wanted` contains. EC2 takes one for each call. */
async function setAttributes(
  SubnetId: string,
  wanted: EC2SubnetAttributes,
): Promise<void> {
  for (const name of ATTRIBUTES) {
    const value = wanted[name];
    if (value === undefined) continue;
    await ec2Client().modifySubnetAttribute({
      SubnetId,
      [name]: typeof value === "boolean" ? { Value: value } : value,
    });
  }
}
