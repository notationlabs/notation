// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { refuseReplace } from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { EC2DhcpOptions } from "src/resources/ec2/ec2-dhcp-options";
import {
  createSent,
  readNeeded,
  readOne,
  remove,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";

export type EC2DhcpOptionsAssociationSchema = {
  Key: { VpcId: string };
  CreateParams: { VpcId: string; DhcpOptionsId: string };
  UpdateParams: { DhcpOptionsId: string };
  ReadResult: {};
};

const ec2DhcpOptionsAssociation = resource<EC2DhcpOptionsAssociationSchema>({
  type: "aws/ec2/EC2DhcpOptionsAssociation",
  provider: "@notation/aws/resources/ec2",
  deletes: "DHCP options of the VPC, such as its DNS servers",
  // EC2 refuses to delete options that a VPC uses.
  blocksDeleteOf: [EC2DhcpOptions.type],
  requireCreateResult: true,
});

const ec2DhcpOptionsAssociationSchema = ec2DhcpOptionsAssociation.defineSchema({
  // A VPC has one set of options at a time, so the association has no ID.
  VpcId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.string(),
  },
  DhcpOptionsId: {
    propertyType: "param",
    presence: "required",
    // `default` is what a delete sets. A read would count it as missing.
    value: v.pipe(
      v.string(),
      v.startsWith("dopt-", "Expected the ID of a set of DHCP options"),
    ),
  },
} as const);

/**
 * The DHCP options that a VPC uses, such as its DNS servers. Deploy refuses a
 * VPC that already has options other than those of AWS. Delete leaves the VPC
 * with `default`, and not with the options that it had before.
 *
 * Follows the blueprint `aws/ec2/dhcp-options-association` at version 1.1.0.
 */
export const EC2DhcpOptionsAssociation =
  ec2DhcpOptionsAssociationSchema.defineOperations({
    create: ({ VpcId, DhcpOptionsId }, context) =>
      keepContext(context, async () => {
        const current = await readNeeded(context, () => optionsOf(VpcId));
        // An earlier attempt found the options of AWS, and sent the change.
        if (context?.sent && current === DhcpOptionsId) return;
        if (!(await isFromAws(current))) {
          throw new Error(
            `${VpcId} already uses the DHCP options ${current}, and Notation can't confirm that this deployment chose them. Associate the VPC with no DHCP options in EC2 if you want to deploy this association.`,
          );
        }
        await createSent(context, () => associate(VpcId, DhcpOptionsId));
        await confirm(VpcId, DhcpOptionsId, context);
      }),

    read: async (key) => {
      const DhcpOptionsId = await optionsOf(key.VpcId);
      if (!DhcpOptionsId) {
        throw new ResourceNotFoundError(
          `${key.VpcId} is associated with no DHCP options`,
        );
      }
      return { ...key, DhcpOptionsId };
    },

    update: ({ VpcId }, _patch, { DhcpOptionsId }, _state, context) =>
      keepContext(context, async () => {
        if ((await optionsOf(VpcId)) === DhcpOptionsId) return;
        try {
          await associate(VpcId, DhcpOptionsId);
        } catch (error) {
          throw mapToStandardError(error);
        }
        await confirm(VpcId, DhcpOptionsId, context);
      }),

    delete: ({ VpcId }, state) =>
      remove(async () => {
        const { Vpcs } = await ec2Client().describeVpcs({ VpcIds: [VpcId] });
        const current = Vpcs?.[0]?.DhcpOptionsId;
        // Someone else has associated other options since.
        if (!current || current !== state.DhcpOptionsId) return;
        await associate(VpcId, NONE);
      }),

    rejectChange: refuseReplace(
      "Replacing this association would leave its VPC without DHCP options, such as DNS servers. Declare an association for the other VPC with its own ID, then remove this one.",
    ),
  });

export type EC2DhcpOptionsAssociationInstance = InstanceType<
  typeof EC2DhcpOptionsAssociation
>;

/** What EC2 takes, and can return, for a VPC without options. */
const NONE = "default";

const associate = (VpcId: string, DhcpOptionsId: string) =>
  ec2Client().associateDhcpOptions({ VpcId, DhcpOptionsId });

/** Returns the ID of the options of a VPC, or undefined if it has none. */
async function optionsOf(VpcId: string): Promise<string | undefined> {
  const { DhcpOptionsId } = await readOne("The VPC", async () => {
    const { Vpcs } = await ec2Client().describeVpcs({ VpcIds: [VpcId] });
    return Vpcs;
  });
  return DhcpOptionsId === NONE ? undefined : DhcpOptionsId || undefined;
}

/** Waits until a read shows the change, so that deploy records the new ID. */
async function confirm(
  VpcId: string,
  wanted: string,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  if ((await optionsOf(VpcId)) === wanted) return;
  throw waiting(`EC2 to use ${wanted} for ${VpcId}`, context, { sent: true });
}

/**
 * Whether nobody chose these options. AWS gives a new VPC the default set of
 * the region. It has an ID like any other set, and nothing marks it, so this
 * compares what it contains.
 */
async function isFromAws(id: string | undefined): Promise<boolean> {
  if (!id) return true;
  const { Tags, DhcpConfigurations } = await readOne(
    "The set of DHCP options",
    async () => {
      const { DhcpOptions } = await ec2Client().describeDhcpOptions({
        DhcpOptionsIds: [id],
      });
      return DhcpOptions;
    },
  );
  const settings = Object.fromEntries(
    (DhcpConfigurations as Configuration[] | undefined)?.map(
      ({ Key = "", Values }) => [Key, Values?.map(({ Value }) => Value)],
    ) ?? [],
  );
  const { "domain-name": domain, "domain-name-servers": servers } = settings;
  return (
    !Tags?.length &&
    Object.keys(settings).length === 2 &&
    domain?.length === 1 &&
    /^(ec2|[a-z0-9-]+\.compute)\.internal$/.test(domain[0] ?? "") &&
    servers?.length === 1 &&
    servers[0] === "AmazonProvidedDNS"
  );
}

type Configuration = { Key?: string; Values?: { Value?: string }[] };
