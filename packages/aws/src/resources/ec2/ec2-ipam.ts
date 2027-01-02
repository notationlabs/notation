// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  checkProgress,
  deleteAndWait,
  listChanges,
  makeChanges,
  refuseRemoval,
  some,
} from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import {
  createOnce,
  readOne,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

export type EC2IpamParams = {
  Tier: "free" | "advanced";
  OperatingRegions?: { RegionName: string }[];
  Description?: string;
  EnablePrivateGua?: boolean;
  MeteredAccount?: "ipam-owner" | "resource-owner";
  Tags?: Tags;
};

export type EC2IpamSchema = {
  Key: { IpamId: string };
  CreateParams: EC2IpamParams;
  UpdateParams: EC2IpamParams;
  ReadResult: {
    IpamArn?: string;
    PublicDefaultScopeId?: string;
    PrivateDefaultScopeId?: string;
    DefaultResourceDiscoveryId?: string;
    DefaultResourceDiscoveryAssociationId?: string;
  };
};

const ec2Ipam = resource<EC2IpamSchema>({
  type: "aws/ec2/EC2Ipam",
  provider: "@notation/aws/resources/ec2",
  deletes: "the record of IP addresses in the IPAM",
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

const ec2IpamSchema = ec2Ipam.defineSchema({
  IpamId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** `advanced` costs money for each IP address that the IPAM manages. */
  Tier: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["free", "advanced"]),
  },
  /** The regions whose addresses the IPAM manages, besides its own. */
  OperatingRegions: {
    ...optional,
    value: v.pipe(
      v.array(v.strictObject({ RegionName: v.string() })),
      v.maxLength(50),
    ),
    default: [],
  },
  Description: { ...optional, value: v.string() },
  /** Whether private IPv6 addresses can come from your own public ranges. */
  EnablePrivateGua: { ...optional, value: v.boolean() },
  /** The account that pays for the addresses. */
  MeteredAccount: {
    ...optional,
    value: v.picklist(["ipam-owner", "resource-owner"]),
  },
  Tags: { ...optional, value: tagsValue, default: {} },
  IpamArn: output,
  PublicDefaultScopeId: output,
  PrivateDefaultScopeId: output,
  DefaultResourceDiscoveryId: output,
  DefaultResourceDiscoveryAssociationId: output,
} as const);

/**
 * An IP Address Manager, which plans and tracks IP addresses. An account can
 * have one in each region. Delete never takes the pools and scopes with it, so
 * EC2 refuses it until they are gone.
 *
 * Follows the blueprint `aws/ec2/ipam` at version 1.1.0.
 */
export const EC2Ipam = ec2IpamSchema.defineOperations({
  create: async ({ Tags, OperatingRegions, ...params }, context) => {
    const { Ipam } = await createOnce(context, (ClientToken) =>
      ec2Client().createIpam({
        ...params,
        OperatingRegions: some(OperatingRegions ?? []),
        ClientToken,
        TagSpecifications: tagSpecifications(Tags, "ipam"),
      }),
    );
    return { IpamId: Ipam.IpamId };
  },

  read: async (key, context, params) => {
    const ipam = await describe(key.IpamId);
    checkProgress(key.IpamId, ipam, context);
    const declared = names(params?.OperatingRegions);
    return inConfigOrder(
      {
        ...key,
        Tier: ipam.Tier,
        // The IPAM always has its own region.
        OperatingRegions: names(ipam.OperatingRegions)
          .filter((name) => name !== ipam.IpamRegion || declared.includes(name))
          .map((RegionName) => ({ RegionName })),
        Description: ipam.Description,
        EnablePrivateGua: ipam.EnablePrivateGua,
        MeteredAccount: ipam.MeteredAccount,
        Tags: tagsOfList(ipam.Tags, "Key", "Value"),
        IpamArn: ipam.IpamArn,
        PublicDefaultScopeId: ipam.PublicDefaultScopeId,
        PrivateDefaultScopeId: ipam.PrivateDefaultScopeId,
        DefaultResourceDiscoveryId: ipam.DefaultResourceDiscoveryId,
        DefaultResourceDiscoveryAssociationId:
          ipam.DefaultResourceDiscoveryAssociationId,
      },
      params,
      ["OperatingRegions"],
    );
  },

  update: async (key, patch, params, _state, context) => {
    const live = await makeChanges(
      key.IpamId,
      context,
      async (at) => {
        const ipam = await describe(key.IpamId);
        checkProgress(key.IpamId, ipam, at);
        return ipam;
      },
      (ipam) => {
        const { added, removed } = listChanges(
          names(ipam.OperatingRegions),
          names(params.OperatingRegions),
        );
        const regions = (list: string[]) =>
          some(
            list
              .filter((name) => name !== ipam.IpamRegion)
              .map((RegionName) => ({ RegionName })),
          );
        const settings = Object.fromEntries(
          SETTINGS.filter(
            (name) => params[name] !== undefined && params[name] !== ipam[name],
          ).map((name) => [name, params[name]]),
        );
        const request = {
          ...settings,
          AddOperatingRegions: regions(added),
          RemoveOperatingRegions: regions(removed),
        };
        if (Object.values(request).every((value) => value === undefined)) {
          return undefined;
        }
        return {
          name: "settings",
          send: () => ec2Client().modifyIpam({ ...key, ...request }),
        };
      },
    );
    if ("Tags" in patch) {
      const current = tagsOfList(live.Tags, "Key", "Value");
      await setTags(key.IpamId, current, params.Tags ?? {});
    }
  },

  delete: (key, _state, context) =>
    deleteAndWait(key.IpamId, context, {
      // Without `Cascade`, which would also delete pools that deploy doesn't
      // know.
      send: () => ec2Client().deleteIpam(key),
      read: async (at) =>
        checkProgress(key.IpamId, await describe(key.IpamId), at),
    }),

  rejectChange: refuseRemoval<EC2IpamParams>(
    "Description",
    "EnablePrivateGua",
    "MeteredAccount",
  ),
});

export type EC2IpamInstance = InstanceType<typeof EC2Ipam>;

const SETTINGS = [
  "Tier",
  "Description",
  "EnablePrivateGua",
  "MeteredAccount",
] as const;

const names = (regions: { RegionName?: string }[] | undefined) =>
  (regions ?? []).flatMap(({ RegionName }) => (RegionName ? [RegionName] : []));

async function describe(id: string) {
  const ipam = await readOne("The IPAM", async () => {
    const { Ipams } = await ec2Client().describeIpams({ IpamIds: [id] });
    return Ipams;
  });
  if (ipam.State === "delete-complete") {
    throw new ResourceNotFoundError("The IPAM was deleted");
  }
  return ipam;
}
