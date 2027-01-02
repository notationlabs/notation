// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { ModifyIpamPoolInput } from "@notation/blueprints-aws-ec2";
import {
  checkProgress,
  deleteAndWait,
  listChanges,
  makeChanges,
  refuseRemoval,
  some,
} from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { EC2IpamScope } from "src/resources/ec2/ec2-ipam-scope";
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

export type EC2IpamPoolUpdateParams = {
  Description?: string;
  AutoImport?: boolean;
  AllocationMinNetmaskLength?: number;
  AllocationMaxNetmaskLength?: number;
  AllocationDefaultNetmaskLength?: number;
  AllocationResourceTags?: { Key: string; Value: string }[];
  Tags?: Tags;
};

export type EC2IpamPoolCreateParams = EC2IpamPoolUpdateParams & {
  IpamScopeId: string;
  AddressFamily: "ipv4" | "ipv6";
  Locale?: string;
  SourceIpamPoolId?: string;
  PubliclyAdvertisable?: boolean;
  AwsService?: "ec2" | "global-services" | "virtual-edge-network";
  PublicIpSource?: "amazon" | "byoip";
  SourceResource?: {
    ResourceId: string;
    ResourceType: "vpc";
    ResourceRegion: string;
    ResourceOwner: string;
  };
};

export type EC2IpamPoolSchema = {
  Key: { IpamPoolId: string };
  CreateParams: EC2IpamPoolCreateParams;
  UpdateParams: EC2IpamPoolUpdateParams;
  ReadResult: { IpamPoolArn?: string };
};

const ec2IpamPool = resource<EC2IpamPoolSchema>({
  type: "aws/ec2/EC2IpamPool",
  provider: "@notation/aws/resources/ec2",
  deletes: "the allocations of IP addresses in the pool",
  // EC2 refuses to delete a scope that has pools, or the source of a pool.
  blocksDeleteOf: [EC2IpamScope.type, "aws/ec2/EC2IpamPool"],
  readLagsCreate: true,
  untested: true,
});

const required = {
  propertyType: "param",
  presence: "required",
  immutable: true,
} as const;
const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const netmask = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(128));

const ec2IpamPoolSchema = ec2IpamPool.defineSchema({
  IpamPoolId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  IpamScopeId: { ...required, value: v.string() },
  AddressFamily: { ...required, value: v.picklist(["ipv4", "ipv6"]) },
  /** The region where resources can use the pool, such as `eu-west-2`. */
  Locale: { ...fixed, value: v.string() },
  /** The pool that this pool gets its ranges from. */
  SourceIpamPoolId: { ...fixed, value: v.string() },
  PubliclyAdvertisable: { ...fixed, value: v.boolean() },
  AwsService: {
    ...fixed,
    value: v.picklist(["ec2", "global-services", "virtual-edge-network"]),
  },
  PublicIpSource: { ...fixed, value: v.picklist(["amazon", "byoip"]) },
  /** The VPC whose range the pool plans. */
  SourceResource: {
    ...fixed,
    value: v.strictObject({
      ResourceId: v.string(),
      ResourceType: v.picklist(["vpc"]),
      ResourceRegion: v.string(),
      ResourceOwner: v.string(),
    }),
  },
  Description: { ...optional, value: v.string() },
  /** Whether IPAM adds existing resources in the range as allocations. */
  AutoImport: { ...optional, value: v.boolean() },
  AllocationMinNetmaskLength: { ...optional, value: netmask },
  AllocationMaxNetmaskLength: { ...optional, value: netmask },
  AllocationDefaultNetmaskLength: { ...optional, value: netmask },
  /** The tags that a resource needs to use the pool. */
  AllocationResourceTags: {
    ...optional,
    value: v.array(v.strictObject({ Key: v.string(), Value: v.string() })),
    default: [],
  },
  Tags: { ...optional, value: tagsValue, default: {} },
  IpamPoolArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A pool of IP addresses in an IPAM scope. Deploy doesn't add ranges to it.
 * Delete never takes the ranges and allocations with it, so EC2 refuses it
 * until they are gone.
 *
 * Follows the blueprint `aws/ec2/ipam-pool` at version 1.1.0.
 */
export const EC2IpamPool = ec2IpamPoolSchema.defineOperations({
  create: async ({ Tags, AllocationResourceTags, ...params }, context) => {
    const { IpamPool } = await createOnce(context, (ClientToken) =>
      ec2Client().createIpamPool({
        ...params,
        AllocationResourceTags: some(AllocationResourceTags ?? []),
        ClientToken,
        TagSpecifications: tagSpecifications(Tags, "ipam-pool"),
      }),
    );
    return { IpamPoolId: IpamPool.IpamPoolId };
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key, context, params) => {
    const pool = await describe(key.IpamPoolId);
    checkProgress(key.IpamPoolId, pool, context);
    return inConfigOrder(
      {
        ...key,
        ...settingsOf(pool),
        AllocationResourceTags: resourceTagsOf(pool),
        Tags: tagsOfList(pool.Tags, "Key", "Value"),
        IpamPoolArn: pool.IpamPoolArn,
      },
      params,
      ["AllocationResourceTags"],
    );
  },

  update: async (key, patch, params, _state, context) => {
    const cleared =
      "AllocationDefaultNetmaskLength" in patch &&
      params.AllocationDefaultNetmaskLength === undefined;
    const live = await makeChanges(
      key.IpamPoolId,
      context,
      async (at) => {
        const pool = await describe(key.IpamPoolId);
        checkProgress(key.IpamPoolId, pool, at);
        return pool;
      },
      (pool) => {
        const { added, removed } = listChanges(
          resourceTagsOf(pool),
          params.AllocationResourceTags ?? [],
          ({ Key, Value }) => JSON.stringify([Key, Value]),
        );
        const settings = settingsOf(pool);
        const request: Omit<ModifyIpamPoolInput, "IpamPoolId"> = {
          ...Object.fromEntries(
            SETTINGS.filter(
              (name) =>
                params[name] !== undefined && params[name] !== settings[name],
            ).map((name) => [name, params[name]]),
          ),
          ClearAllocationDefaultNetmaskLength:
            (cleared &&
              settings.AllocationDefaultNetmaskLength !== undefined) ||
            undefined,
          AddAllocationResourceTags: some(added),
          RemoveAllocationResourceTags: some(removed),
        };
        if (Object.values(request).every((value) => value === undefined)) {
          return undefined;
        }
        return {
          name: "settings",
          send: () => ec2Client().modifyIpamPool({ ...key, ...request }),
        };
      },
    );
    if ("Tags" in patch) {
      const current = tagsOfList(live.Tags, "Key", "Value");
      await setTags(key.IpamPoolId, current, params.Tags ?? {});
    }
  },

  delete: (key, _state, context) =>
    deleteAndWait(key.IpamPoolId, context, {
      // Without `Cascade`, which would also delete ranges and allocations that
      // deploy doesn't know.
      send: () => ec2Client().deleteIpamPool(key),
      read: async (at) =>
        checkProgress(key.IpamPoolId, await describe(key.IpamPoolId), at),
    }),

  rejectChange: refuseRemoval<EC2IpamPoolCreateParams>(
    "Description",
    "AutoImport",
    "AllocationMinNetmaskLength",
    "AllocationMaxNetmaskLength",
  ),
});

export type EC2IpamPoolInstance = InstanceType<typeof EC2IpamPool>;

const SETTINGS = [
  "Description",
  "AutoImport",
  "AllocationMinNetmaskLength",
  "AllocationMaxNetmaskLength",
  "AllocationDefaultNetmaskLength",
] as const;

type Pool = Awaited<ReturnType<typeof describe>>;

const settingsOf = (pool: Pool) => ({
  Description: pool.Description,
  AutoImport: pool.AutoImport,
  AllocationMinNetmaskLength: pool.AllocationMinNetmaskLength,
  AllocationMaxNetmaskLength: pool.AllocationMaxNetmaskLength,
  AllocationDefaultNetmaskLength: pool.AllocationDefaultNetmaskLength,
});

const resourceTagsOf = (pool: Pool) =>
  (pool.AllocationResourceTags ?? []).map(({ Key, Value }) => ({
    Key: Key ?? "",
    Value: Value ?? "",
  }));

async function describe(id: string) {
  const pool = await readOne("The IPAM pool", async () => {
    const { IpamPools } = await ec2Client().describeIpamPools({
      IpamPoolIds: [id],
    });
    return IpamPools;
  });
  if (pool.State === "delete-complete") {
    throw new ResourceNotFoundError("The IPAM pool was deleted");
  }
  return pool;
}
