// Checking level: standard
import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { resource } from "@notation/resource";
import {
  listChanges,
  refuseRemoval,
  refuseReplace,
  some,
} from "src/resources/ec2/changes";
import { canonicalCidr, ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2SecurityGroup } from "src/resources/ec2/ec2-security-group";
import { EC2Subnet } from "src/resources/ec2/ec2-subnet";
import {
  configureNew,
  createdId,
  createOnce,
  readOne,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import { onlyDeclared } from "src/resources/utils/declared-members";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";

type Addresses = {
  SecondaryPrivateIpAddresses?: string[];
  Ipv4Prefixes?: string[];
  Ipv6Addresses?: string[];
  Ipv6Prefixes?: string[];
};

export type EC2NetworkInterfaceUpdateParams = Addresses & {
  Description?: string;
  Groups?: string[];
  SourceDestCheck?: boolean;
  /** Only `true`, because EC2 can't undo it. */
  EnablePrimaryIpv6?: boolean;
  ConnectionTrackingSpecification?: {
    TcpEstablishedTimeout?: number;
    UdpStreamTimeout?: number;
    UdpTimeout?: number;
  };
  Tags?: Tags;
};

export type EC2NetworkInterfaceCreateParams =
  EC2NetworkInterfaceUpdateParams & {
    SubnetId: string;
    PrivateIpAddress?: string;
    InterfaceType?: "efa" | "efa-only" | "trunk";
    SecondaryPrivateIpAddressCount?: number;
    Ipv4PrefixCount?: number;
    Ipv6AddressCount?: number;
    Ipv6PrefixCount?: number;
  };

export type EC2NetworkInterfaceSchema = {
  Key: { NetworkInterfaceId: string };
  CreateParams: EC2NetworkInterfaceCreateParams;
  UpdateParams: EC2NetworkInterfaceUpdateParams;
  ReadResult: {
    MacAddress?: string;
    PrivateDnsName?: string;
    VpcId?: string;
    AvailabilityZone?: string;
  };
};

const ec2NetworkInterface = resource<EC2NetworkInterfaceSchema>({
  type: "aws/ec2/EC2NetworkInterface",
  provider: "@notation/aws/resources/ec2",
  deletes: "the IP addresses and the MAC address of the interface",
  // EC2 refuses to delete these while the interface uses them.
  blocksDeleteOf: [EC2Subnet.type, EC2SecurityGroup.type],
  readLagsCreate: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;
const count = v.pipe(v.number(), v.integer(), v.minValue(1));
const seconds = v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)));

/** An address in the form that EC2 stores. */
const address = (kind: string, bits: number) =>
  v.pipe(
    v.string(),
    v.check((text) => {
      const range = `${text}/${bits}`;
      return (
        text.includes(":") === (bits === 128) && canonicalCidr(range) === range
      );
    }, `Expected an ${kind} address in its short form, with small letters`),
  );
const ipv4 = address("IPv4", 32);
const ipv6 = address("IPv6", 128);

const ec2NetworkInterfaceSchema = ec2NetworkInterface.defineSchema({
  NetworkInterfaceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  SubnetId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The primary address. EC2 chooses one from the subnet if it is left out. */
  PrivateIpAddress: { ...fixed, value: ipv4 },
  /** The kind of interface. An ordinary one if it is left out. */
  InterfaceType: { ...fixed, value: v.picklist(["efa", "efa-only", "trunk"]) },
  /** How many more addresses EC2 chooses for the new interface. */
  SecondaryPrivateIpAddressCount: { ...fixed, value: count },
  Ipv4PrefixCount: { ...fixed, value: count },
  Ipv6AddressCount: { ...fixed, value: count },
  Ipv6PrefixCount: { ...fixed, value: count },
  /** Deploy leaves the addresses of a kind alone if their list is left out. */
  SecondaryPrivateIpAddresses: { ...optional, value: v.array(ipv4) },
  Ipv4Prefixes: { ...optional, value: v.array(ipv4Cidr) },
  Ipv6Addresses: { ...optional, value: v.array(ipv6) },
  Ipv6Prefixes: { ...optional, value: v.array(ipv6Cidr) },
  Description: { ...optional, value: v.string() },
  /** The security groups. The default group of the VPC if it is left out. */
  Groups: { ...optional, value: v.pipe(v.array(v.string()), v.minLength(1)) },
  /**
   * Whether EC2 drops traffic that is neither from nor to the interface. Turn it
   * off for an instance that routes traffic.
   */
  SourceDestCheck: { ...optional, value: v.boolean(), default: true },
  /** Makes an IPv6 address the primary one, which can't be undone. */
  EnablePrimaryIpv6: { ...optional, value: v.boolean() },
  /** After how many seconds idle connections end. */
  ConnectionTrackingSpecification: {
    ...optional,
    value: v.strictObject({
      TcpEstablishedTimeout: seconds,
      UdpStreamTimeout: seconds,
      UdpTimeout: seconds,
    }),
  },
  Tags: { ...optional, value: tagsValue, default: {} },
  MacAddress: output,
  PrivateDnsName: output,
  VpcId: output,
  AvailabilityZone: output,
} as const);

/**
 * A network interface, which keeps its addresses when it moves between
 * instances. Deploy doesn't attach it, and never takes an address from another
 * interface.
 *
 * Follows the blueprint `aws/ec2/network-interface` at version 1.1.0.
 */
export const EC2NetworkInterface = ec2NetworkInterfaceSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    const {
      SecondaryPrivateIpAddresses: _secondary,
      Ipv4Prefixes: _prefixes4,
      Ipv6Addresses: _addresses6,
      Ipv6Prefixes: _prefixes6,
      SourceDestCheck,
      Tags,
      ...settings
    } = params;
    const [first, later] = splitAddresses(params);
    let NetworkInterfaceId = createdId(context);
    if (!NetworkInterfaceId) {
      const created = await createOnce(context, (ClientToken) =>
        ec2.createNetworkInterface({
          ...settings,
          Ipv4Prefixes: first.Ipv4Prefixes?.map((Ipv4Prefix) => ({
            Ipv4Prefix,
          })),
          Ipv6Addresses: first.Ipv6Addresses?.map((Ipv6Address) => ({
            Ipv6Address,
          })),
          Ipv6Prefixes: first.Ipv6Prefixes?.map((Ipv6Prefix) => ({
            Ipv6Prefix,
          })),
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "network-interface"),
        }),
      );
      NetworkInterfaceId = created.NetworkInterface.NetworkInterfaceId;
    }
    const id = NetworkInterfaceId;
    if (SourceDestCheck === false || Object.keys(later).length > 0) {
      await configureNew(id, context, {
        configure: async () => {
          await setAddresses(id, await describe(id), later);
          if (SourceDestCheck === false) await modify(id, { SourceDestCheck });
        },
        delete: () => ec2.deleteNetworkInterface({ NetworkInterfaceId: id }),
      });
    }
    return { NetworkInterfaceId: id };
  },

  // The other fixed fields are left out, because EC2 can't change them.
  read: async (key, _context, params) => {
    const live = await describe(key.NetworkInterfaceId);
    return inConfigOrder(
      {
        ...key,
        ...addressesOf(live),
        ...settingsOf(live),
        ConnectionTrackingSpecification: onlyDeclared(
          trackingOf(live),
          params?.ConnectionTrackingSpecification,
        ),
        Tags: tagsOfList(live.TagSet, "Key", "Value"),
        PrivateIpAddress: live.PrivateIpAddress,
        MacAddress: live.MacAddress,
        PrivateDnsName: live.PrivateDnsName,
        VpcId: live.VpcId,
        AvailabilityZone: live.AvailabilityZone,
      },
      params,
      ["Groups", ...LISTS],
    );
  },

  update: async (key, patch, params) => {
    const id = key.NetworkInterfaceId;
    const live = await describe(id);
    try {
      // EC2 takes only one attribute in a request.
      const wanted = {
        ...params,
        SourceDestCheck: params.SourceDestCheck ?? true,
        // With the other timeouts, because AWS doesn't say whether it keeps one
        // that the request leaves out.
        ConnectionTrackingSpecification:
          params.ConnectionTrackingSpecification && {
            ...trackingOf(live),
            ...params.ConnectionTrackingSpecification,
          },
      };
      for (const name of ATTRIBUTES) {
        if (name in patch && wanted[name] !== undefined) {
          await modify(id, { [name]: wanted[name] });
        }
      }
      await setAddresses(id, live, params);
      // It needs an IPv6 address, which the call before can add.
      if (patch.EnablePrimaryIpv6)
        await modify(id, { EnablePrimaryIpv6: true });
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const current = tagsOfList(live.TagSet, "Key", "Value");
      await setTags(id, current, params.Tags ?? {});
    }
  },

  delete: async (key, _state, context) => {
    const id = key.NetworkInterfaceId;
    try {
      await ec2Client().deleteNetworkInterface(key);
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return;
      const code = (errorMetadata(error) as { code?: string } | undefined)
        ?.code;
      if (code !== "InvalidNetworkInterface.InUse") {
        throw mapToStandardError(error, { known });
      }
      const { Attachment } = await describe(id);
      if (Attachment?.Status === "detaching") {
        throw waiting(`EC2 to detach ${id}`, context);
      }
      throw new Error(
        `The network interface ${id} is still attached${Attachment?.InstanceId ? ` to ${Attachment.InstanceId}` : ""}. Detach it before you delete it.`,
        { cause: error },
      );
    }
  },

  rejectChange: (...change) =>
    rejectReplacement(...change) ?? rejectRemoval(...change),

  deriveParams: ({ config }) => {
    for (const [total, list] of COUNTS) {
      if (config[total] !== undefined && config[list] !== undefined) {
        throw new Error(`Set either ${total} or ${list}.`);
      }
    }
    if (config.Ipv6AddressCount && config.Ipv6PrefixCount) {
      throw new Error(
        "Set either Ipv6AddressCount or Ipv6PrefixCount, because EC2 takes only one of them. List the others in Ipv6Addresses or Ipv6Prefixes.",
      );
    }
    if ((config.EnablePrimaryIpv6 as unknown) === false) {
      throw new Error(
        "EnablePrimaryIpv6 can only be true. Leave it out if you don't need a primary IPv6 address.",
      );
    }
    return {};
  },
});

export type EC2NetworkInterfaceInstance = InstanceType<
  typeof EC2NetworkInterface
>;

const rejectReplacement = refuseReplace<EC2NetworkInterfaceCreateParams>(
  "Replacing this network interface would lose its addresses and cut off its traffic. Declare another interface with its own ID, move the traffic to it, then remove this one.",
);

const rejectRemoval = refuseRemoval<EC2NetworkInterfaceCreateParams>(
  "Description",
  "Groups",
  "EnablePrimaryIpv6",
  "ConnectionTrackingSpecification",
);

const LISTS = [
  "SecondaryPrivateIpAddresses",
  "Ipv4Prefixes",
  "Ipv6Addresses",
  "Ipv6Prefixes",
] as const;

const COUNTS = [
  ["SecondaryPrivateIpAddressCount", "SecondaryPrivateIpAddresses"],
  ["Ipv4PrefixCount", "Ipv4Prefixes"],
  ["Ipv6AddressCount", "Ipv6Addresses"],
  ["Ipv6PrefixCount", "Ipv6Prefixes"],
] as const;

const ATTRIBUTES = [
  "Description",
  "Groups",
  "SourceDestCheck",
  "ConnectionTrackingSpecification",
] as const;

/**
 * Splits the lists of a new interface into those that the create sends, and
 * those that later calls add. For each address family, a create takes only one
 * list or count.
 */
function splitAddresses(
  params: EC2NetworkInterfaceCreateParams,
): [first: Addresses, later: Addresses] {
  const first: Addresses = {};
  const later: Addresses = {};
  const taken = {
    4: Boolean(params.SecondaryPrivateIpAddressCount ?? params.Ipv4PrefixCount),
    6: Boolean(params.Ipv6AddressCount ?? params.Ipv6PrefixCount),
  };
  for (const name of LISTS) {
    const list = some(params[name] ?? []);
    if (!list) continue;
    const family = name.startsWith("Ipv6") ? 6 : 4;
    // Next to PrivateIpAddress, the create can't take more addresses.
    if (taken[family] || name === "SecondaryPrivateIpAddresses") {
      later[name] = list;
    } else {
      first[name] = list;
      taken[family] = true;
    }
  }
  return [first, later];
}

type Live = Awaited<ReturnType<typeof describe>>;

const describe = (id: string) =>
  readOne("The network interface", async () => {
    const { NetworkInterfaces } = await ec2Client().describeNetworkInterfaces({
      NetworkInterfaceIds: [id],
    });
    return NetworkInterfaces;
  });

const addressesOf = (live: Live) => ({
  SecondaryPrivateIpAddresses: (live.PrivateIpAddresses ?? []).flatMap(
    ({ Primary, PrivateIpAddress }) =>
      PrivateIpAddress && !Primary ? [PrivateIpAddress] : [],
  ),
  Ipv4Prefixes: (live.Ipv4Prefixes ?? []).flatMap(
    ({ Ipv4Prefix }) => Ipv4Prefix ?? [],
  ),
  Ipv6Addresses: (live.Ipv6Addresses ?? []).flatMap(
    ({ Ipv6Address }) => Ipv6Address ?? [],
  ),
  Ipv6Prefixes: (live.Ipv6Prefixes ?? []).flatMap(
    ({ Ipv6Prefix }) => Ipv6Prefix ?? [],
  ),
});

const settingsOf = (live: Live) => ({
  Description: live.Description,
  // The blueprint's type of the answer has no members for a group.
  Groups: ((live.Groups ?? []) as { GroupId?: string }[]).flatMap(
    ({ GroupId }) => GroupId ?? [],
  ),
  SourceDestCheck: live.SourceDestCheck,
  // EC2 can drop it when the interface is detached, and deploy sets it again.
  EnablePrimaryIpv6: (live.Ipv6Addresses ?? []).some(
    (entry) => entry.IsPrimaryIpv6,
  ),
});

const trackingOf = ({ ConnectionTrackingConfiguration: live }: Live) => ({
  TcpEstablishedTimeout: live?.TcpEstablishedTimeout,
  UdpStreamTimeout: live?.UdpStreamTimeout,
  UdpTimeout: live?.UdpTimeout,
});

const modify = (
  NetworkInterfaceId: string,
  {
    Description,
    SourceDestCheck,
    ...rest
  }: Pick<
    EC2NetworkInterfaceUpdateParams,
    (typeof ATTRIBUTES)[number] | "EnablePrimaryIpv6"
  >,
) =>
  ec2Client().modifyNetworkInterfaceAttribute({
    NetworkInterfaceId,
    ...rest,
    ...(Description !== undefined && { Description: { Value: Description } }),
    ...(SourceDestCheck !== undefined && {
      SourceDestCheck: { Value: SourceDestCheck },
    }),
  });

/**
 * Makes the addresses equal to the lists that `wanted` has. Adds addresses
 * before it removes any, so that a refusal cuts off no traffic. EC2 takes only
 * one list in a request.
 */
async function setAddresses(
  NetworkInterfaceId: string,
  live: Live,
  wanted: Addresses,
): Promise<void> {
  const ec2 = ec2Client();
  const current = addressesOf(live);
  const lists = LISTS.map((name) => ({
    name,
    ...listChanges(current[name], wanted[name] ?? current[name]),
  }));
  for (const { name, added } of lists) {
    if (added.length === 0) continue;
    await (name === "SecondaryPrivateIpAddresses" || name === "Ipv4Prefixes"
      ? ec2.assignPrivateIpAddresses({
          NetworkInterfaceId,
          [requestName(name)]: added,
          // EC2 then refuses an address that another interface has.
          AllowReassignment: false,
        })
      : ec2.assignIpv6Addresses({ NetworkInterfaceId, [name]: added }));
  }
  for (const { name, removed } of lists) {
    if (removed.length === 0) continue;
    await (name === "SecondaryPrivateIpAddresses" || name === "Ipv4Prefixes"
      ? ec2.unassignPrivateIpAddresses({
          NetworkInterfaceId,
          [requestName(name)]: removed,
        })
      : ec2.unassignIpv6Addresses({ NetworkInterfaceId, [name]: removed }));
  }
}

const requestName = (name: "SecondaryPrivateIpAddresses" | "Ipv4Prefixes") =>
  name === "Ipv4Prefixes" ? name : "PrivateIpAddresses";
