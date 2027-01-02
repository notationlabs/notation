// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  configureNew,
  createdId,
  createError,
  ipv6ReplaceReason,
  readOne,
  readOrMissing,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

type EC2VpcAttributes = {
  EnableDnsSupport?: boolean;
  EnableDnsHostnames?: boolean;
  EnableNetworkAddressUsageMetrics?: boolean;
};

export type EC2VpcUpdateParams = EC2VpcAttributes & {
  Tags?: Record<string, string>;
};

export type EC2VpcCreateParams = EC2VpcUpdateParams & {
  CidrBlock?: string;
  InstanceTenancy?: "default" | "dedicated";
  Ipv4IpamPoolId?: string;
  Ipv4NetmaskLength?: number;
  AmazonProvidedIpv6CidrBlock?: boolean;
  Ipv6CidrBlock?: string;
  Ipv6CidrBlockNetworkBorderGroup?: string;
  Ipv6IpamPoolId?: string;
  Ipv6NetmaskLength?: number;
  Ipv6Pool?: string;
};

export type EC2VpcSchema = {
  Key: { VpcId: string };
  CreateParams: EC2VpcCreateParams;
  UpdateParams: EC2VpcUpdateParams;
  ReadResult: {};
};

const ec2Vpc = resource<EC2VpcSchema>({
  type: "aws/ec2/EC2Vpc",
  provider: "@notation/aws/resources/ec2",
  // EC2 refuses to delete a VPC that still contains anything.
  deletes: "network that other resources run in",
  readLagsCreate: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;

const ec2VpcSchema = ec2Vpc.defineSchema({
  VpcId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The IPv4 range, from /16 to /28. Leave it out to take one from an IPAM pool. */
  CidrBlock: { ...fixed, value: v.string() },
  /** With `dedicated`, instances run on hardware of their own, which costs more. */
  InstanceTenancy: { ...fixed, value: v.picklist(["default", "dedicated"]) },
  Ipv4IpamPoolId: { ...fixed, value: v.string() },
  Ipv4NetmaskLength: { ...fixed, value: v.pipe(v.number(), v.integer()) },
  /** Asks Amazon for an IPv6 range with a /56 prefix. */
  AmazonProvidedIpv6CidrBlock: { ...fixed, value: v.boolean() },
  Ipv6CidrBlock: { ...fixed, value: v.string() },
  Ipv6CidrBlockNetworkBorderGroup: { ...fixed, value: v.string() },
  Ipv6IpamPoolId: { ...fixed, value: v.string() },
  Ipv6NetmaskLength: { ...fixed, value: v.pipe(v.number(), v.integer()) },
  Ipv6Pool: { ...fixed, value: v.string() },
  /** Whether Amazon's DNS server answers queries in the VPC. */
  EnableDnsSupport: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: true,
  },
  /** Whether instances get DNS hostnames. Needs `EnableDnsSupport`. */
  EnableDnsHostnames: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
  EnableNetworkAddressUsageMetrics: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A virtual private network. Deploy never takes over an existing VPC. EC2
 * deletes the default security group, network ACL and route table with it.
 *
 * Follows the blueprint `aws/ec2/vpc` at version 1.1.0.
 */
export const EC2Vpc = ec2VpcSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    const {
      EnableDnsSupport,
      EnableDnsHostnames,
      EnableNetworkAddressUsageMetrics,
      Tags,
      ...request
    } = params;
    let VpcId = createdId(context);
    if (!VpcId) {
      try {
        const { Vpc } = await ec2.createVpc({
          ...request,
          TagSpecifications: tagSpecifications(Tags, "vpc"),
        });
        VpcId = Vpc.VpcId;
      } catch (error) {
        throw createError(error, context);
      }
    }
    const id = VpcId;
    await configureNew(id, context, {
      configure: () => setAttributes(id, params),
      delete: () => ec2.deleteVpc({ VpcId: id }),
    });
    return { VpcId: id };
  },

  read: async (key, context) => {
    const vpc = await describe(key.VpcId);
    checkState(
      key.VpcId,
      vpc.State,
      { changing: ["pending"], failed: [] },
      context,
    );
    return {
      ...key,
      ...(await getAttributes(key.VpcId)),
      Tags: tagsOfList(vpc.Tags, "Key", "Value"),
    };
  },

  update: async (key, patch, params) => {
    try {
      await setAttributes(key.VpcId, patch);
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const { Tags } = await describe(key.VpcId);
      const current = tagsOfList(Tags, "Key", "Value");
      await setTags(key.VpcId, current, params.Tags ?? {});
    }
  },

  delete: (key) => remove(() => ec2Client().deleteVpc(key)),

  rejectChange: (previous, desired, context) =>
    ipv6ReplaceReason("VPC", previous, desired, context, {
      ipv6: [
        "AmazonProvidedIpv6CidrBlock",
        "Ipv6CidrBlock",
        "Ipv6CidrBlockNetworkBorderGroup",
        "Ipv6IpamPoolId",
        "Ipv6NetmaskLength",
        "Ipv6Pool",
      ],
      others: [
        "CidrBlock",
        "InstanceTenancy",
        "Ipv4IpamPoolId",
        "Ipv4NetmaskLength",
      ],
    }),
});

export type EC2VpcInstance = InstanceType<typeof EC2Vpc>;

const describe = (VpcId: string) =>
  readOne("The VPC", async () => {
    const { Vpcs } = await ec2Client().describeVpcs({ VpcIds: [VpcId] });
    return Vpcs;
  });

// EC2 returns one attribute for each call.
async function getAttributes(VpcId: string) {
  const ec2 = ec2Client();
  const [support, hostnames, metrics] = await readOrMissing("The VPC", () =>
    Promise.all([
      ec2.describeVpcAttribute({ VpcId, Attribute: "enableDnsSupport" }),
      ec2.describeVpcAttribute({ VpcId, Attribute: "enableDnsHostnames" }),
      ec2.describeVpcAttribute({
        VpcId,
        Attribute: "enableNetworkAddressUsageMetrics",
      }),
    ]),
  );
  return {
    EnableDnsSupport: support.EnableDnsSupport.Value,
    EnableDnsHostnames: hostnames.EnableDnsHostnames.Value,
    EnableNetworkAddressUsageMetrics:
      metrics.EnableNetworkAddressUsageMetrics.Value,
  };
}

/**
 * Sets the attributes that `wanted` contains. EC2 takes one for each call, and
 * refuses hostnames without DNS support.
 */
async function setAttributes(
  VpcId: string,
  wanted: EC2VpcAttributes,
): Promise<void> {
  const names = [
    "EnableDnsSupport",
    "EnableDnsHostnames",
    "EnableNetworkAddressUsageMetrics",
  ] as const;
  const order = wanted.EnableDnsSupport === false ? names.toReversed() : names;
  for (const name of order) {
    const Value = wanted[name];
    if (Value === undefined) continue;
    await ec2Client().modifyVpcAttribute({ VpcId, [name]: { Value } });
  }
}
