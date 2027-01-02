// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource } from "@notation/resource";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2SecurityGroup } from "src/resources/ec2/ec2-security-group";
import {
  createError,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";

const PEERS = [
  "CidrIpv4",
  "CidrIpv6",
  "PrefixListId",
  "ReferencedGroupId",
] as const;

type Rule = {
  IpProtocol: string;
  FromPort?: number | null;
  ToPort?: number | null;
  Description?: string | null;
} & { [K in (typeof PEERS)[number]]?: string | null };

export type EC2SecurityGroupRuleUpdateParams = Rule & {
  Tags?: Record<string, string>;
};

export type EC2SecurityGroupRuleSchema = {
  Key: { SecurityGroupRuleId: string };
  CreateParams: EC2SecurityGroupRuleUpdateParams & {
    GroupId: string;
    IsEgress?: boolean;
  };
  UpdateParams: EC2SecurityGroupRuleUpdateParams;
  ReadResult: {};
};

const ec2SecurityGroupRule = resource<EC2SecurityGroupRuleSchema>({
  type: "aws/ec2/EC2SecurityGroupRule",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 deletes the rules of a group with it, and refuses to delete a group
  // that a rule of another group names.
  blocksDeleteOf: [EC2SecurityGroup.type],
  readLagsCreate: true,
});

const peer = {
  propertyType: "param",
  presence: "optional",
  default: null,
} as const;

const port = {
  propertyType: "param",
  presence: "optional",
  value: v.nullable(
    v.pipe(v.number(), v.integer(), v.minValue(-1), v.maxValue(65_535)),
  ),
  default: null,
} as const;

const ec2SecurityGroupRuleSchema = ec2SecurityGroupRule.defineSchema({
  SecurityGroupRuleId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  GroupId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Whether the rule is for outbound traffic. */
  IsEgress: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    default: false,
  },
  /** `tcp`, `udp`, `icmp`, `icmpv6`, another protocol's number, or `-1` for all. */
  IpProtocol: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(-1|tcp|udp|icmp|icmpv6|(?!(1|6|17|58)$)(0|[1-9]\d{0,2}))$/,
        "Expected tcp, udp, icmp, icmpv6, the number of another protocol, or -1 for all",
      ),
    ),
  },
  /** The first port, or the ICMP type. */
  FromPort: port,
  /** The last port, or the ICMP code. */
  ToPort: port,
  CidrIpv4: { ...peer, value: v.nullable(ipv4Cidr) },
  CidrIpv6: { ...peer, value: v.nullable(ipv6Cidr) },
  PrefixListId: { ...peer, value: v.nullable(v.string()) },
  /** Another security group, or the same one. */
  ReferencedGroupId: { ...peer, value: v.nullable(v.string()) },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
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
 * An inbound or outbound rule of a security group, with one range, prefix list
 * or group. Deploy changes it in place, and never takes over an existing rule.
 *
 * Follows the blueprint `aws/ec2/security-group-rule` at version 1.1.0.
 */
export const EC2SecurityGroupRule = ec2SecurityGroupRuleSchema.defineOperations(
  {
    create: async (params, context) => {
      const { Description, CidrIpv4, CidrIpv6, PrefixListId, ...rule } =
        ruleRequest(params);
      const permission = {
        IpProtocol: rule.IpProtocol,
        FromPort: rule.FromPort,
        ToPort: rule.ToPort,
        ...(CidrIpv4 && { IpRanges: [{ CidrIp: CidrIpv4, Description }] }),
        ...(CidrIpv6 && { Ipv6Ranges: [{ CidrIpv6, Description }] }),
        ...(PrefixListId && { PrefixListIds: [{ PrefixListId, Description }] }),
        ...(rule.ReferencedGroupId && {
          UserIdGroupPairs: [{ GroupId: rule.ReferencedGroupId, Description }],
        }),
      };
      const request = {
        GroupId: params.GroupId,
        IpPermissions: [permission],
        TagSpecifications: tagSpecifications(
          params.Tags,
          "security-group-rule",
        ),
      };
      const ec2 = ec2Client();
      try {
        const { SecurityGroupRules } = params.IsEgress
          ? await ec2.authorizeSecurityGroupEgress(request)
          : await ec2.authorizeSecurityGroupIngress(request);
        return {
          SecurityGroupRuleId: SecurityGroupRules[0]!.SecurityGroupRuleId,
        };
      } catch (error) {
        if (matchError(error)?.kind === "already exists") {
          throw new Error(
            `${params.GroupId} already has this rule, and Notation can't confirm that this deployment created it. Each new group has an outbound rule that allows all traffic.`,
            { cause: error },
          );
        }
        throw createError(error, context);
      }
    },

    read: async (key) => {
      const rule = await describe(key.SecurityGroupRuleId);
      const ports = hasPorts(rule.IpProtocol);
      return {
        ...key,
        IpProtocol: rule.IpProtocol,
        // EC2 returns -1 for the ports of a protocol that has none.
        FromPort: ports ? (rule.FromPort ?? null) : null,
        ToPort: ports ? (rule.ToPort ?? null) : null,
        CidrIpv4: rule.CidrIpv4 ?? null,
        CidrIpv6: rule.CidrIpv6 ?? null,
        PrefixListId: rule.PrefixListId ?? null,
        ReferencedGroupId: rule.ReferencedGroupInfo?.GroupId ?? null,
        Description: rule.Description || null,
        Tags: tagsOfList(rule.Tags, "Key", "Value"),
      };
    },

    update: async (key, patch, params) => {
      const { Tags: _, ...changes } = patch;
      if (Object.keys(changes).length > 0) {
        const request = {
          GroupId: params.GroupId,
          SecurityGroupRules: [
            { ...key, SecurityGroupRule: ruleRequest(params) },
          ],
        };
        try {
          await ec2Client().modifySecurityGroupRules(request);
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) {
        const { Tags } = await describe(key.SecurityGroupRuleId);
        const current = tagsOfList(Tags, "Key", "Value");
        await setTags(key.SecurityGroupRuleId, current, params.Tags ?? {});
      }
    },

    delete: (key, { GroupId, IsEgress }) => {
      const ec2 = ec2Client();
      const request = {
        GroupId,
        SecurityGroupRuleIds: [key.SecurityGroupRuleId],
      };
      return remove(() =>
        IsEgress
          ? ec2.revokeSecurityGroupEgress(request)
          : ec2.revokeSecurityGroupIngress(request),
      );
    },

    // The blueprint doesn't say whether EC2 can turn a range into a group.
    rejectChange: (previous, desired, { replace }) => {
      if (!desired || replace) return undefined;
      const before = PEERS.find((name) => previous[name]);
      const after = PEERS.find((name) => desired[name]);
      if (!before || !after || before === after) return undefined;
      return `Deploy can't change a rule from ${before} to ${after}. Declare the new rule with another ID, and remove this one.`;
    },
  },
);

export type EC2SecurityGroupRuleInstance = InstanceType<
  typeof EC2SecurityGroupRule
>;

const describe = (SecurityGroupRuleId: string) =>
  readOne("The security group rule", async () => {
    const { SecurityGroupRules } = await ec2Client().describeSecurityGroupRules(
      { SecurityGroupRuleIds: [SecurityGroupRuleId] },
    );
    return SecurityGroupRules;
  });

const hasPorts = (protocol: string | undefined) =>
  ["tcp", "udp", "icmp", "icmpv6"].includes(protocol ?? "");

/** The rule as EC2 takes it. Throws if EC2 would read it as a wider rule. */
function ruleRequest(rule: Rule) {
  const peers = PEERS.filter((name) => rule[name]);
  if (peers.length !== 1) {
    throw new Error(
      `A security group rule needs exactly one of ${PEERS.join(", ")}, but has ${peers.join(" and ") || "none"}`,
    );
  }
  const ports = [rule.FromPort, rule.ToPort].filter((port) => port != null);
  if (ports.length !== (hasPorts(rule.IpProtocol) ? 2 : 0)) {
    throw new Error(
      hasPorts(rule.IpProtocol)
        ? `A rule for ${rule.IpProtocol} needs FromPort and ToPort`
        : `A rule for protocol ${rule.IpProtocol} can't have FromPort or ToPort, because it applies to all ports`,
    );
  }
  return {
    IpProtocol: rule.IpProtocol,
    FromPort: rule.FromPort ?? undefined,
    ToPort: rule.ToPort ?? undefined,
    CidrIpv4: rule.CidrIpv4 ?? undefined,
    CidrIpv6: rule.CidrIpv6 ?? undefined,
    PrefixListId: rule.PrefixListId ?? undefined,
    ReferencedGroupId: rule.ReferencedGroupId ?? undefined,
    Description: rule.Description ?? undefined,
  };
}
