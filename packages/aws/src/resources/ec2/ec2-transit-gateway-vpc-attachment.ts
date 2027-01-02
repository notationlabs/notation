// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  deleteAndWait,
  listChanges,
  makeChanges,
  readFirst,
  refuseRemoval,
  some,
} from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Subnet } from "src/resources/ec2/ec2-subnet";
import { EC2TransitGateway } from "src/resources/ec2/ec2-transit-gateway";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  createError,
  readOne,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import { onlyDeclared } from "src/resources/utils/declared-members";
import { findEntry } from "src/resources/utils/find-entry";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

type OnOff = "enable" | "disable";

export type EC2TransitGatewayVpcAttachmentOptions = {
  DnsSupport?: OnOff;
  SecurityGroupReferencingSupport?: OnOff;
  Ipv6Support?: OnOff;
  ApplianceModeSupport?: OnOff;
};

export type EC2TransitGatewayVpcAttachmentUpdateParams = {
  SubnetIds: string[];
  Options?: EC2TransitGatewayVpcAttachmentOptions;
  Tags?: Tags;
};

export type EC2TransitGatewayVpcAttachmentCreateParams =
  EC2TransitGatewayVpcAttachmentUpdateParams & {
    TransitGatewayId: string;
    VpcId: string;
  };

export type EC2TransitGatewayVpcAttachmentSchema = {
  Key: { TransitGatewayAttachmentId: string };
  CreateParams: EC2TransitGatewayVpcAttachmentCreateParams;
  UpdateParams: EC2TransitGatewayVpcAttachmentUpdateParams;
  ReadResult: { State?: string };
};

const ec2TransitGatewayVpcAttachment =
  resource<EC2TransitGatewayVpcAttachmentSchema>({
    type: "aws/ec2/EC2TransitGatewayVpcAttachment",
    provider: "@notation/aws/resources/ec2",
    deletes: "the routes and route table associations of the attachment",
    // EC2 refuses to delete these while the attachment uses them.
    blocksDeleteOf: [EC2Vpc.type, EC2Subnet.type, EC2TransitGateway.type],
    readLagsCreate: true,
    untested: true,
  });

const fixed = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
} as const;
const onOff = v.optional(v.picklist(["enable", "disable"]));

const ec2TransitGatewayVpcAttachmentSchema =
  ec2TransitGatewayVpcAttachment.defineSchema({
    TransitGatewayAttachmentId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    TransitGatewayId: fixed,
    VpcId: fixed,
    /** At most one subnet in each Availability Zone. */
    SubnetIds: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.array(v.string()), v.minLength(1)),
    },
    Options: {
      propertyType: "param",
      presence: "optional",
      value: v.strictObject({
        DnsSupport: onOff,
        SecurityGroupReferencingSupport: onOff,
        Ipv6Support: onOff,
        /** Keeps both directions of a connection in one Availability Zone. */
        ApplianceModeSupport: onOff,
      }),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: tagsValue,
      default: {},
    },
    /**
     * `pendingAcceptance` means that the owner of the transit gateway still has
     * to accept the attachment.
     */
    State: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * The attachment of a VPC to a transit gateway. Deploy changes its subnets and
 * options in place. It doesn't wait for the owner of a shared transit gateway
 * to accept it.
 *
 * Follows the blueprint `aws/ec2/transit-gateway-vpc-attachment` at version
 * 1.1.0.
 */
export const EC2TransitGatewayVpcAttachment =
  ec2TransitGatewayVpcAttachmentSchema.defineOperations({
    create: async ({ Tags, ...params }, context) => {
      const ec2 = ec2Client();
      const existing = await readFirst(context, () => findFor(params));
      if (existing) {
        throw new Error(
          `The VPC ${params.VpcId} already has the attachment ${existing.TransitGatewayAttachmentId} to ${params.TransitGatewayId}, and can have only one. Notation can't confirm that this deployment created it, and doesn't take it over. If an interrupted deploy made it, delete it in EC2 and deploy again.`,
        );
      }
      try {
        const { TransitGatewayVpcAttachment: created } =
          await ec2.createTransitGatewayVpcAttachment({
            ...params,
            TagSpecifications: tagSpecifications(
              Tags,
              "transit-gateway-attachment",
            ),
          });
        if (!created?.TransitGatewayAttachmentId) {
          throw new Error(
            "EC2 returned no ID for the attachment. Look for it in EC2 before you deploy again.",
          );
        }
        return {
          TransitGatewayAttachmentId: created.TransitGatewayAttachmentId,
        };
      } catch (error) {
        throw createError(error, context);
      }
    },

    // The fixed fields are left out, because EC2 can't change them.
    read: async (key, context, params) => {
      const attachment = await describe(key.TransitGatewayAttachmentId);
      checkAttachment(attachment, context);
      return inConfigOrder(
        {
          ...key,
          SubnetIds: attachment.SubnetIds ?? [],
          Options: onlyDeclared(optionsOf(attachment), params?.Options),
          Tags: tagsOfList(attachment.Tags, "Key", "Value"),
          State: attachment.State,
        },
        params,
        ["SubnetIds"],
      );
    },

    update: async (key, patch, params, _state, context) => {
      const id = key.TransitGatewayAttachmentId;
      const live = await makeChanges(
        id,
        context,
        async (at) => {
          const attachment = await describe(id);
          checkAttachment(attachment, at);
          return attachment;
        },
        (attachment) => {
          const { added, removed } = listChanges(
            attachment.SubnetIds ?? [],
            params.SubnetIds,
          );
          const options = optionsOf(attachment);
          const wanted = { ...options, ...params.Options };
          const changed = OPTIONS.some(
            (name) => wanted[name] !== options[name],
          );
          if (added.length + removed.length === 0 && !changed) return undefined;
          return {
            name: "subnets and options",
            send: () =>
              ec2Client().modifyTransitGatewayVpcAttachment({
                ...key,
                AddSubnetIds: some(added),
                RemoveSubnetIds: some(removed),
                // All of them, because AWS doesn't say whether it keeps an
                // option that the request leaves out.
                Options: changed ? wanted : undefined,
              }),
          };
        },
      );
      if ("Tags" in patch) {
        const current = tagsOfList(live.Tags, "Key", "Value");
        await setTags(id, current, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteAndWait(key.TransitGatewayAttachmentId, context, {
        send: () => ec2Client().deleteTransitGatewayVpcAttachment(key),
        read: () => describe(key.TransitGatewayAttachmentId),
      }),

    rejectChange:
      refuseRemoval<EC2TransitGatewayVpcAttachmentCreateParams>("Options"),
  });

export type EC2TransitGatewayVpcAttachmentInstance = InstanceType<
  typeof EC2TransitGatewayVpcAttachment
>;

const OPTIONS = [
  "DnsSupport",
  "SecurityGroupReferencingSupport",
  "Ipv6Support",
  "ApplianceModeSupport",
] as const;

type Attachment = Awaited<ReturnType<typeof describe>>;

async function describe(id: string) {
  const attachment = await readOne(
    "The transit gateway VPC attachment",
    async () => {
      const { TransitGatewayVpcAttachments } =
        await ec2Client().describeTransitGatewayVpcAttachments({
          TransitGatewayAttachmentIds: [id],
        });
      return TransitGatewayVpcAttachments;
    },
  );
  // EC2 still lists a deleted attachment for a while.
  if (attachment.State === "deleted") {
    throw new ResourceNotFoundError("The attachment was deleted");
  }
  return attachment;
}

/** Finds the attachment that already connects the VPC and the gateway. */
const findFor = (params: { TransitGatewayId: string; VpcId: string }) =>
  findEntry(
    async (NextToken) => {
      const page = await ec2Client().describeTransitGatewayVpcAttachments({
        NextToken,
      });
      return {
        entries: page.TransitGatewayVpcAttachments?.filter(
          ({ State }) =>
            !["deleting", "deleted", "failed", "rejected"].includes(State),
        ),
        next: page.NextToken,
      };
    },
    (entry) => [entry.TransitGatewayId, entry.VpcId],
    [params.TransitGatewayId, params.VpcId],
  );

const optionsOf = ({
  Options,
}: Attachment): EC2TransitGatewayVpcAttachmentOptions =>
  Object.fromEntries(
    OPTIONS.flatMap((name) => (Options?.[name] ? [[name, Options[name]]] : [])),
  );

const checkAttachment = (
  { TransitGatewayAttachmentId, State }: Attachment,
  context: Parameters<typeof checkState>[3],
) =>
  checkState(
    TransitGatewayAttachmentId,
    State,
    {
      changing: [
        "initiating",
        "initiatingRequest",
        "rollingBack",
        "pending",
        "modifying",
        "deleting",
        "rejecting",
        "failing",
      ],
      failed: ["failed", "rejected"],
    },
    context,
  );
