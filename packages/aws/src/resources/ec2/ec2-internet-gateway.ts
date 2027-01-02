// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  configureNew,
  createdId,
  createError,
  readOne,
  remove,
  removeWhenFree,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

export type EC2InternetGatewayParams = {
  VpcId?: string | null;
  Tags?: Record<string, string>;
};

export type EC2InternetGatewaySchema = {
  Key: { InternetGatewayId: string };
  CreateParams: EC2InternetGatewayParams;
  UpdateParams: EC2InternetGatewayParams;
  ReadResult: {};
};

const ec2InternetGateway = resource<EC2InternetGatewaySchema>({
  type: "aws/ec2/EC2InternetGateway",
  provider: "@notation/aws/resources/ec2",
  deletes: "internet access of its VPC",
  // EC2 refuses to delete a VPC that has a gateway.
  blocksDeleteOf: [EC2Vpc.type],
  readLagsCreate: true,
});

const ec2InternetGatewaySchema = ec2InternetGateway.defineSchema({
  InternetGatewayId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The VPC that the gateway is attached to. A VPC can have one gateway. */
  VpcId: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.string()),
    default: null,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A gateway between a VPC and the internet, with its attachment to the VPC.
 * Deploy never takes over an existing gateway. Delete detaches it first.
 *
 * Follows the blueprint `aws/ec2/internet-gateway` at version 1.1.0, and
 * `aws/ec2/internet-gateway-attachment` at version 1.1.0 for its VPC.
 */
export const EC2InternetGateway = ec2InternetGatewaySchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    let InternetGatewayId = createdId(context);
    if (!InternetGatewayId) {
      try {
        const { InternetGateway } = await ec2.createInternetGateway({
          TagSpecifications: tagSpecifications(params.Tags, "internet-gateway"),
        });
        InternetGatewayId = InternetGateway.InternetGatewayId;
      } catch (error) {
        throw createError(error, context);
      }
    }
    const id = InternetGatewayId;
    await configureNew(id, context, {
      configure: () => attach(id, params.VpcId ?? null),
      delete: () => ec2.deleteInternetGateway({ InternetGatewayId: id }),
    });
    return { InternetGatewayId: id };
  },

  read: async (key, context) => {
    const gateway = await describe(key.InternetGatewayId);
    const [attachment] = gateway.Attachments ?? [];
    checkState(
      `the attachment of ${key.InternetGatewayId}`,
      attachment?.State,
      { changing: ["attaching", "detaching"], failed: [] },
      context,
    );
    return {
      ...key,
      VpcId: attachedVpc(gateway),
      Tags: tagsOfList(gateway.Tags, "Key", "Value"),
    };
  },

  update: async (key, patch, params) => {
    const id = key.InternetGatewayId;
    try {
      if ("VpcId" in patch) await attach(id, params.VpcId ?? null);
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const { Tags } = await describe(id);
      await setTags(id, tagsOfList(Tags, "Key", "Value"), params.Tags ?? {});
    }
  },

  delete: async (key, _state, context) => {
    // A VPC that is already gone must not keep the gateway from being deleted.
    // EC2 refuses to detach it while the VPC still has a public address, such
    // as that of a load balancer.
    await removeWhenFree(key.InternetGatewayId, context, () =>
      attach(key.InternetGatewayId, null),
    );
    await remove(() => ec2Client().deleteInternetGateway(key));
  },
});

export type EC2InternetGatewayInstance = InstanceType<
  typeof EC2InternetGateway
>;

const describe = (InternetGatewayId: string) =>
  readOne("The internet gateway", async () => {
    const { InternetGateways } = await ec2Client().describeInternetGateways({
      InternetGatewayIds: [InternetGatewayId],
    });
    return InternetGateways;
  });

function attachedVpc(gateway: {
  Attachments?: { State: string; VpcId: string }[];
}): string | null {
  const attached = gateway.Attachments?.find(
    ({ State }) => State !== "detached",
  );
  return attached?.VpcId ?? null;
}

/** Moves the gateway to the VPC, or detaches it if `VpcId` is null. */
async function attach(
  InternetGatewayId: string,
  VpcId: string | null,
): Promise<void> {
  const ec2 = ec2Client();
  const { InternetGateways } = await ec2.describeInternetGateways({
    InternetGatewayIds: [InternetGatewayId],
  });
  const current = InternetGateways[0] && attachedVpc(InternetGateways[0]);
  if (current === VpcId) return;
  if (current) {
    await ec2.detachInternetGateway({ InternetGatewayId, VpcId: current });
  }
  if (VpcId) await ec2.attachInternetGateway({ InternetGatewayId, VpcId });
}
