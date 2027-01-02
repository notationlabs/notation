// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { CreateNetworkAclEntryInput } from "@notation/blueprints-aws-ec2";
import { ifFound, readFirst, refuseReplace } from "src/resources/ec2/changes";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2NetworkAcl } from "src/resources/ec2/ec2-network-acl";
import { createError, readOne, remove } from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";

export type EC2NetworkAclEntryKey = {
  NetworkAclId: string;
  Egress: boolean;
  RuleNumber: number;
};

export type EC2NetworkAclEntryUpdateParams = {
  Protocol: string;
  RuleAction: "allow" | "deny";
  CidrBlock?: string | null;
  Ipv6CidrBlock?: string | null;
  PortRange?: { From: number; To: number } | null;
  IcmpTypeCode?: { Type: number; Code: number } | null;
};

export type EC2NetworkAclEntrySchema = {
  Key: EC2NetworkAclEntryKey;
  CreateParams: EC2NetworkAclEntryKey & EC2NetworkAclEntryUpdateParams;
  UpdateParams: EC2NetworkAclEntryUpdateParams;
  ReadResult: {};
};

const ec2NetworkAclEntry = resource<EC2NetworkAclEntrySchema>({
  type: "aws/ec2/EC2NetworkAclEntry",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 deletes the entries with their network ACL.
  blocksDeleteOf: [EC2NetworkAcl.type],
  requireCreateResult: true,
  readLagsCreate: true,
});

const key = {
  propertyType: "param",
  presence: "required",
  primaryKey: true,
  immutable: true,
} as const;
const setting = { propertyType: "param", presence: "required" } as const;
const optional = {
  propertyType: "param",
  presence: "optional",
  default: null,
} as const;
const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const ec2NetworkAclEntrySchema = ec2NetworkAclEntry.defineSchema({
  NetworkAclId: { ...key, value: v.string() },
  /** Whether the rule is for traffic that leaves the subnet. */
  Egress: { ...key, value: v.boolean() },
  /** EC2 evaluates the rules of a direction from the lowest number. */
  RuleNumber: { ...key, value: whole(1, 32_766) },
  /** The number of the protocol, such as `6` for TCP, or `-1` for all. */
  Protocol: {
    ...setting,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(-1|0|[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/,
        "Expected the number of a protocol, which EC2 stores: 6 for TCP, 17 for UDP, 1 for ICMP, 58 for ICMPv6, or -1 for all",
      ),
    ),
  },
  RuleAction: { ...setting, value: v.picklist(["allow", "deny"]) },
  CidrBlock: { ...optional, value: v.nullable(ipv4Cidr) },
  Ipv6CidrBlock: { ...optional, value: v.nullable(ipv6Cidr) },
  /** For TCP and UDP. */
  PortRange: {
    ...optional,
    value: v.nullable(
      v.pipe(
        v.strictObject({ From: whole(0, 65_535), To: whole(0, 65_535) }),
        v.check(({ From, To }) => From <= To, "Expected From up to To"),
      ),
    ),
  },
  /** For ICMP and ICMPv6. `-1` means all types or codes. */
  IcmpTypeCode: {
    ...optional,
    value: v.nullable(
      v.strictObject({ Type: whole(-1, 255), Code: whole(-1, 255) }),
    ),
  },
} as const);

/**
 * A numbered rule of a network ACL, for one direction. Deploy changes it in
 * place, and never takes over an existing rule.
 *
 * Follows the blueprint `aws/ec2/network-acl-entry` at version 1.1.0.
 */
export const EC2NetworkAclEntry = ec2NetworkAclEntrySchema.defineOperations({
  create: async (params, context) => {
    const request = entryRequest(params);
    // EC2 accepts an entry that is the same as an existing one.
    if (await readFirst(context, () => ifFound(describe(params)))) {
      throw new Error(
        `The network ACL ${params.NetworkAclId} already has an ${params.Egress ? "outbound" : "inbound"} entry ${params.RuleNumber}. Notation doesn't take over an existing entry, so delete it first.`,
      );
    }
    try {
      await ec2Client().createNetworkAclEntry(request);
    } catch (error) {
      throw createError(error, context);
    }
  },

  read: async (key) => {
    const entry = await describe(key);
    const { PortRange: ports, IcmpTypeCode: icmp } = entry;
    return {
      ...key,
      Protocol: entry.Protocol,
      RuleAction: entry.RuleAction,
      CidrBlock: entry.CidrBlock ?? null,
      Ipv6CidrBlock: entry.Ipv6CidrBlock ?? null,
      PortRange: ports ? { From: ports.From, To: ports.To } : null,
      IcmpTypeCode: icmp ? { Type: icmp.Type, Code: icmp.Code } : null,
    };
  },

  update: async (key, _patch, params) => {
    const request = entryRequest({ ...params, ...key });
    try {
      await ec2Client().replaceNetworkAclEntry(request);
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: ({ NetworkAclId, Egress, RuleNumber }) =>
    remove(() =>
      ec2Client().deleteNetworkAclEntry({ NetworkAclId, Egress, RuleNumber }),
    ),

  rejectChange: refuseReplace(
    "Replacing this entry would leave the subnets of its network ACL without the rule until the new one exists, which can cut off or allow traffic. Declare the new entry with its own ID, then remove this one.",
  ),

  deriveParams: ({ config }) => {
    checkEntry(config);
    return {};
  },
});

export type EC2NetworkAclEntryInstance = InstanceType<
  typeof EC2NetworkAclEntry
>;

async function describe(key: EC2NetworkAclEntryKey) {
  const acl = await readOne("The network ACL", async () => {
    const { NetworkAcls } = await ec2Client().describeNetworkAcls({
      NetworkAclIds: [key.NetworkAclId],
    });
    return NetworkAcls;
  });
  const entry = acl.Entries?.find(
    ({ Egress, RuleNumber }) =>
      Egress === key.Egress && RuleNumber === key.RuleNumber,
  );
  if (!entry) {
    throw new ResourceNotFoundError("The network ACL entry was not found");
  }
  return entry;
}

const PORTS = ["6", "17"];
const ICMP = ["1", "58"];

/** Refuses an entry that EC2 would refuse or apply to more than was meant. */
function checkEntry(entry: {
  Protocol?: unknown;
  CidrBlock?: unknown;
  Ipv6CidrBlock?: unknown;
  PortRange?: unknown;
  IcmpTypeCode?: unknown;
}): void {
  if (!entry.CidrBlock === !entry.Ipv6CidrBlock) {
    throw new Error("Set either CidrBlock or Ipv6CidrBlock.");
  }
  // At plan, the protocol can be a reference to an output.
  if (typeof entry.Protocol !== "string") return;
  const ports = PORTS.includes(entry.Protocol);
  const icmp = ICMP.includes(entry.Protocol);
  if (!entry.PortRange === ports) {
    throw new Error(
      ports
        ? `Protocol ${entry.Protocol} needs a PortRange. Use From 0 and To 65535 for all ports.`
        : `Protocol ${entry.Protocol} can't have a PortRange.`,
    );
  }
  if (!entry.IcmpTypeCode === icmp) {
    throw new Error(
      icmp
        ? `Protocol ${entry.Protocol} needs an IcmpTypeCode. Use Type -1 and Code -1 for all.`
        : `Protocol ${entry.Protocol} can't have an IcmpTypeCode.`,
    );
  }
}

function entryRequest(
  params: EC2NetworkAclEntryKey & EC2NetworkAclEntryUpdateParams,
): CreateNetworkAclEntryInput {
  checkEntry(params);
  const { CidrBlock, Ipv6CidrBlock, PortRange, IcmpTypeCode, ...rest } = params;
  const range = CidrBlock ? { CidrBlock } : { Ipv6CidrBlock: Ipv6CidrBlock! };
  return {
    ...rest,
    ...range,
    ...(PortRange && { PortRange }),
    ...(IcmpTypeCode && { IcmpTypeCode }),
  };
}
