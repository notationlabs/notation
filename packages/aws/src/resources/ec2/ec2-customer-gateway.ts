// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { createNew, deleteAndWait } from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { readOne, setTags, tagsValue } from "src/resources/ec2/shared";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

export type EC2CustomerGatewayUpdateParams = { Tags?: Tags };

export type EC2CustomerGatewayCreateParams = EC2CustomerGatewayUpdateParams & {
  Type: "ipsec.1";
  IpAddress?: string;
  CertificateArn?: string;
  BgpAsn?: number;
  BgpAsnExtended?: number;
  DeviceName?: string;
};

export type EC2CustomerGatewaySchema = {
  Key: { CustomerGatewayId: string };
  CreateParams: EC2CustomerGatewayCreateParams;
  UpdateParams: EC2CustomerGatewayUpdateParams;
  ReadResult: {};
};

const ec2CustomerGateway = resource<EC2CustomerGatewaySchema>({
  type: "aws/ec2/EC2CustomerGateway",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  readLagsCreate: true,
  untested: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;
const asn = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const ec2CustomerGatewaySchema = ec2CustomerGateway.defineSchema({
  CustomerGatewayId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(["ipsec.1"]),
  },
  /** The public address of the device, or of the NAT device before it. */
  IpAddress: { ...fixed, value: v.string() },
  /** The certificate that the device uses in place of a pre-shared key. */
  CertificateArn: { ...fixed, value: v.string() },
  /** The BGP number of the device, up to 2147483647. */
  BgpAsn: { ...fixed, value: asn(1, 2_147_483_647) },
  /** A BGP number of the device from 2147483648. */
  BgpAsnExtended: { ...fixed, value: asn(2_147_483_648, 4_294_967_295) },
  DeviceName: { ...fixed, value: v.pipe(v.string(), v.maxLength(255)) },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * Your end of a VPN connection, as AWS knows it. EC2 returns an existing
 * gateway for the same settings, and deploy refuses to take it over.
 *
 * Follows the blueprint `aws/ec2/customer-gateway` at version 1.1.0.
 */
export const EC2CustomerGateway = ec2CustomerGatewaySchema.defineOperations({
  create: async ({ Tags, ...params }, context) => {
    const ec2 = ec2Client();
    const CustomerGatewayId = await createNew("customer gateway", context, {
      existing: async () =>
        ((await ec2.describeCustomerGateways({})).CustomerGateways ?? []).map(
          (gateway) => gateway.CustomerGatewayId,
        ),
      create: () =>
        ec2.createCustomerGateway({
          ...params,
          TagSpecifications: tagSpecifications(Tags, "customer-gateway"),
        }),
      idOf: ({ CustomerGateway }) => CustomerGateway?.CustomerGatewayId,
    });
    return { CustomerGatewayId };
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key, context) => {
    const gateway = await describe(key.CustomerGatewayId);
    checkState(
      key.CustomerGatewayId,
      gateway.State,
      { changing: ["pending", "deleting"], failed: [] },
      context,
    );
    return { ...key, Tags: tagsOfList(gateway.Tags, "Key", "Value") };
  },

  update: async (key, patch, params) => {
    if (!("Tags" in patch)) return;
    const { Tags } = await describe(key.CustomerGatewayId);
    const current = tagsOfList(Tags, "Key", "Value");
    await setTags(key.CustomerGatewayId, current, params.Tags ?? {});
  },

  delete: (key, _state, context) =>
    deleteAndWait(key.CustomerGatewayId, context, {
      send: () => ec2Client().deleteCustomerGateway(key),
      read: () => describe(key.CustomerGatewayId),
    }),

  deriveParams: ({ config }) => {
    if (config.IpAddress === undefined && config.CertificateArn === undefined) {
      throw new Error("Set IpAddress, CertificateArn or both.");
    }
    if (config.BgpAsn !== undefined && config.BgpAsnExtended !== undefined) {
      throw new Error("Set either BgpAsn or BgpAsnExtended.");
    }
    return {};
  },
});

export type EC2CustomerGatewayInstance = InstanceType<
  typeof EC2CustomerGateway
>;

/** Reads a gateway. EC2 still lists a deleted one for a while. */
async function describe(id: string) {
  const gateway = await readOne("The customer gateway", async () => {
    const { CustomerGateways } = await ec2Client().describeCustomerGateways({
      CustomerGatewayIds: [id],
    });
    return CustomerGateways;
  });
  if (gateway.State === "deleted") {
    throw new ResourceNotFoundError("The customer gateway was deleted");
  }
  return gateway;
}
