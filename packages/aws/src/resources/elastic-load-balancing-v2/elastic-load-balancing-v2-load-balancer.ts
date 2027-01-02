// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeLoadBalancersOutput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { inConfigOrder } from "src/resources/utils/config-order";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { tagsValue } from "src/resources/tags";
import { elasticLoadBalancingV2Client } from "./client";
import {
  attributeList,
  attributesValue,
  change,
  changedAttributes,
  configureNew,
  createdArn,
  createError,
  isSet,
  observedAttributes,
  onlyArn,
  readAttributes,
  readOrMissing,
  readTags,
  rejectAttributeRemoval,
  removedParam,
  setTags,
  type Attributes,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () =>
      import("@notation/blueprints-aws-elastic-load-balancing-v2/load-balancer"),
  )
).values;

const NAME = "ElasticLoadBalancingV2LoadBalancer";
const PROTECTION = "deletion_protection.enabled";

export type ElasticLoadBalancingV2LoadBalancerKey = { LoadBalancerArn: string };

export type ElasticLoadBalancingV2SubnetMapping = {
  SubnetId: string;
  AllocationId?: string;
  PrivateIPv4Address?: string;
  IPv6Address?: string;
  SourceNatIpv6Prefix?: string;
};

export type ElasticLoadBalancingV2LoadBalancerUpdateParams = {
  /** The IDs of the subnets. Set either this or `SubnetMappings`. */
  Subnets?: string[];
  /** The subnets of a Network Load Balancer, with an address for each one. */
  SubnetMappings?: ElasticLoadBalancingV2SubnetMapping[];
  SecurityGroups?: string[];
  EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic?: (typeof values)["EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic"][number];
  IpAddressType?: (typeof values)["IpAddressType"][number];
  EnablePrefixForIpv6SourceNat?: (typeof values)["EnablePrefixForIpv6SourceNat"][number];
  IpamPools?: { Ipv4IpamPoolId?: string };
  /**
   * The attributes to set, such as `deletion_protection.enabled` or
   * `access_logs.s3.enabled`. Deploy leaves every other attribute as it is.
   */
  Attributes?: Attributes;
  Tags?: Record<string, string>;
};

export type ElasticLoadBalancingV2LoadBalancerCreateParams =
  ElasticLoadBalancingV2LoadBalancerUpdateParams & {
    LoadBalancerName: string;
    Scheme?: (typeof values)["Scheme"][number];
    Type?: (typeof values)["Type"][number];
    CustomerOwnedIpv4Pool?: string;
  };

export type ElasticLoadBalancingV2LoadBalancerReadResult = {
  DNSName?: string;
  CanonicalHostedZoneId?: string;
  VpcId?: string;
};

export type ElasticLoadBalancingV2LoadBalancerSchema = {
  Key: ElasticLoadBalancingV2LoadBalancerKey;
  CreateParams: ElasticLoadBalancingV2LoadBalancerCreateParams;
  UpdateParams: ElasticLoadBalancingV2LoadBalancerUpdateParams;
  ReadResult: ElasticLoadBalancingV2LoadBalancerReadResult;
};

const elasticLoadBalancingV2LoadBalancer =
  resource<ElasticLoadBalancingV2LoadBalancerSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2LoadBalancer",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "listeners and the DNS name",
    requireCreateResult: true,
    readLagsCreate: true,
    // Names, because the EC2 classes need the package of another service.
    blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
  });

const elasticLoadBalancingV2LoadBalancerSchema =
  elasticLoadBalancingV2LoadBalancer.defineSchema({
    LoadBalancerArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** Up to 32 letters, digits and hyphens. It is part of the DNS name. */
    LoadBalancerName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!-|internal-)[A-Za-z0-9-]{1,32}(?<!-)$/,
          "Expected up to 32 letters, digits and hyphens, without a hyphen at the start or the end, and not starting with internal-",
        ),
      ),
    },
    /** `application`, `network` or `gateway`. AWS's default is `application`. */
    Type: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.Type),
    },
    /** `internet-facing` or `internal`. */
    Scheme: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.Scheme),
    },
    /** [Application Load Balancers on Outposts] The pool of addresses. */
    CustomerOwnedIpv4Pool: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(/^(ipv4pool-coip-)[a-zA-Z0-9]+$/),
      ),
    },
    Subnets: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.array(v.string()), v.minLength(1)),
    },
    SubnetMappings: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(
          v.object({
            SubnetId: v.string(),
            /** The Elastic IP address of an internet-facing load balancer. */
            AllocationId: v.optional(v.string()),
            /** The address of an internal load balancer. */
            PrivateIPv4Address: v.optional(v.string()),
            IPv6Address: v.optional(v.string()),
            /** The IPv6 prefix for source NAT, for UDP listeners. */
            SourceNatIpv6Prefix: v.optional(v.string()),
          }),
        ),
        v.minLength(1),
      ),
    },
    SecurityGroups: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(v.string()),
        v.minLength(1, "Expected at least one security group"),
      ),
    },
    /** [Network Load Balancers] Whether the rules apply to PrivateLink. */
    EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(
        values.EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic,
      ),
    },
    IpAddressType: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.IpAddressType),
    },
    /** [Network Load Balancers] Source NAT with IPv6 prefixes, for UDP. */
    EnablePrefixForIpv6SourceNat: {
      propertyType: "param",
      presence: "optional",
      default: "off",
      value: v.picklist(values.EnablePrefixForIpv6SourceNat),
    },
    /** [Application Load Balancers] The IPAM pool of the public addresses. */
    IpamPools: {
      propertyType: "param",
      presence: "optional",
      value: v.object({
        Ipv4IpamPoolId: v.optional(
          v.pipe(
            v.string(),
            v.maxLength(1000),
            v.regex(/^(ipam-pool-)[a-zA-Z0-9]+$/),
          ),
        ),
      }),
    },
    /** The attributes to set, by key. Deploy leaves every other one as it is. */
    Attributes: {
      propertyType: "param",
      presence: "optional",
      value: attributesValue,
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
    /** The name to send requests to. Point a DNS record at it. */
    DNSName: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    /** The Route 53 zone of `DNSName`, which an alias record needs. */
    CanonicalHostedZoneId: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    VpcId: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

const KEPT = [
  "SecurityGroups",
  "EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic",
  "IpAddressType",
] as const;

const keptMessage = (param: string) =>
  `AWS keeps ${param} when an update leaves it out. Set the value that you want instead of removing it.`;

const gatewaySubnetMessage = (subnet: string) =>
  `AWS can't remove the subnet ${subnet} from a Gateway Load Balancer. Declare another load balancer instead.`;

/**
 * An Application, Network or Gateway Load Balancer, which costs money while it
 * exists. Deploy refuses a name that is taken. If someone else creates a load
 * balancer with the same name and settings between the search and the create,
 * deploy takes theirs over.
 *
 * Deploy never turns deletion protection off by itself. Notation leaves out the
 * minimum capacity, because a reservation costs money for as long as it exists.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/load-balancer` at version 1.0.0.
 */
export const ElasticLoadBalancingV2LoadBalancer =
  elasticLoadBalancingV2LoadBalancerSchema.defineOperations({
    create: async (params, context) => {
      const key = {
        LoadBalancerArn:
          createdArn(context) ?? (await createLoadBalancer(params, context)),
      };
      if (needsConfiguring(params)) {
        await configureNew(key.LoadBalancerArn, context, {
          configure: () => configureNewLoadBalancer(key, params, context),
          delete: () => elasticLoadBalancingV2Client().deleteLoadBalancer(key),
        });
      }
      return key;
    },

    read: async (key, context, params) => {
      // Destroy asks this about a create whose answer was lost. It then stops if
      // the name is taken, because a load balancer costs money.
      if (!key.LoadBalancerArn && params?.LoadBalancerName) {
        if (await nameIsTaken(params.LoadBalancerName)) return key;
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      const live = await describe(key);
      checkState(
        `the load balancer ${live.LoadBalancerName}`,
        live.State?.Code,
        { changing: ["provisioning"], failed: ["failed"] },
        context,
      );
      const subnets = subnetIds(live);
      const read = {
        ...key,
        ...(params?.Subnets && { Subnets: subnets }),
        ...(params?.SubnetMappings && {
          SubnetMappings: observedMappings(subnets, params.SubnetMappings),
        }),
        SecurityGroups: live.SecurityGroups?.length
          ? live.SecurityGroups
          : undefined,
        EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: enforcement(live),
        IpAddressType: live.IpAddressType,
        EnablePrefixForIpv6SourceNat:
          live.EnablePrefixForIpv6SourceNat ?? "off",
        // Deploy compares only what the read returns, so a pool that someone
        // removed has to be an empty object.
        IpamPools: live.IpamPools ?? (params?.IpamPools && {}),
        ...(params?.Attributes && {
          Attributes: observedAttributes(
            await liveAttributes(key),
            params.Attributes,
          ),
        }),
        Tags: await readTags(NAME, key.LoadBalancerArn),
        DNSName: live.DNSName,
        CanonicalHostedZoneId: live.CanonicalHostedZoneId,
        VpcId: live.VpcId,
      };
      return inConfigOrder(read, params, ["Subnets", "SecurityGroups"]);
    },

    update: async (key, patch, params) => {
      const kept = KEPT.find(
        (name) => name in patch && params[name] === undefined,
      );
      if (kept) throw new Error(keptMessage(kept));
      const client = elasticLoadBalancingV2Client();
      const live = await describe(key);

      // An address type without public IPv4 addresses can't have a pool.
      if ("IpamPools" in patch && !params.IpamPools) {
        await change(() =>
          client.modifyIpPools({ ...key, RemoveIpamPools: ["ipv4"] }),
        );
      }

      if (
        "Subnets" in patch ||
        "SubnetMappings" in patch ||
        "EnablePrefixForIpv6SourceNat" in patch
      ) {
        const wanted = wantedSubnets(params);
        const lost = subnetIds(live).find((id) => !wanted.includes(id));
        if (live.Type === "gateway" && lost) {
          throw new Error(gatewaySubnetMessage(lost));
        }
        const IpAddressType = params.IpAddressType ?? live.IpAddressType;
        // SetSubnets refuses an address type for an Application Load Balancer,
        // although AWS documents it.
        const isApplication = live.Type === "application";
        // AWS doesn't say what it does with the settings that this leaves out.
        const changed = await change(() =>
          client.setSubnets({
            ...key,
            ...subnetInput(params),
            IpAddressType: isApplication ? undefined : IpAddressType,
            EnablePrefixForIpv6SourceNat:
              params.EnablePrefixForIpv6SourceNat ??
              (live.EnablePrefixForIpv6SourceNat === "on" ? "off" : undefined),
          }),
        );
        if (
          isApplication &&
          IpAddressType &&
          changed.IpAddressType !== IpAddressType
        ) {
          await change(() =>
            client.setIpAddressType({ ...key, IpAddressType }),
          );
        }
      } else if ("IpAddressType" in patch && params.IpAddressType) {
        const { IpAddressType } = params;
        await change(() => client.setIpAddressType({ ...key, IpAddressType }));
      }

      if (
        "SecurityGroups" in patch ||
        "EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic" in patch
      ) {
        await change(() =>
          client.setSecurityGroups({
            ...key,
            SecurityGroups: params.SecurityGroups ?? live.SecurityGroups ?? [],
            EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic:
              params.EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic ??
              enforcement(live),
          }),
        );
      }

      const { IpamPools } = params;
      if ("IpamPools" in patch && IpamPools) {
        await change(() => client.modifyIpPools({ ...key, IpamPools }));
      }

      if ("Attributes" in patch) {
        await change(async () =>
          setAttributes(key, await liveAttributes(key), params.Attributes),
        );
      }
      if ("Tags" in patch) {
        await setTags(NAME, key.LoadBalancerArn, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      keepContext(context, async () => {
        if (!context?.deleting) await deleteLoadBalancer(key);
        try {
          await describe(key);
        } catch (error) {
          if (ResourceNotFoundError.is(error)) return;
          throw error;
        }
        throw waiting("AWS to delete the load balancer", context, {
          deleting: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (
        (replace || !desired) &&
        previous.Attributes?.[PROTECTION] === "true"
      ) {
        return `The load balancer ${previous.LoadBalancerName} has deletion protection, and this change would delete it. Set the attribute ${PROTECTION} to "false" and deploy, then make the change.`;
      }
      if (replace) {
        return `Replacing this ${NAME} would delete its listeners and change its DNS name.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const kept = removedParam(previous, desired, KEPT);
      if (kept) return keptMessage(kept);
      if (
        previous.Type === "network" &&
        !previous.SecurityGroups &&
        desired.SecurityGroups
      ) {
        return "AWS can't add security groups to a Network Load Balancer that it created without one. Declare another load balancer instead.";
      }
      const lost = previous.Type === "gateway" && lostSubnet(previous, desired);
      if (lost) return gatewaySubnetMessage(lost);
      return rejectAttributeRemoval(previous, desired);
    },

    deriveParams: ({ config }) => {
      if (isSet(config, "Subnets") === isSet(config, "SubnetMappings")) {
        throw new Error("Set either Subnets or SubnetMappings.");
      }
      if (
        isSet(config, "EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic") &&
        !isSet(config, "SecurityGroups")
      ) {
        throw new Error(
          "EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic needs SecurityGroups.",
        );
      }
      return {};
    },
  });

export type ElasticLoadBalancingV2LoadBalancerInstance = InstanceType<
  typeof ElasticLoadBalancingV2LoadBalancer
>;

type Params = ElasticLoadBalancingV2LoadBalancerCreateParams;
type Live = NonNullable<DescribeLoadBalancersOutput["LoadBalancers"]>[number];

async function createLoadBalancer(
  params: Params,
  context: ResourceOperationContext | undefined,
): Promise<string> {
  const name = params.LoadBalancerName;
  const taken = `The account already has the load balancer ${name} in this Region, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it, and it costs money until you delete it. If it is yours and carries no traffic, delete it and deploy again. Otherwise, choose another name.`;
  if (await nameIsTaken(name)) throw new Error(taken);
  let output;
  try {
    output = await elasticLoadBalancingV2Client().createLoadBalancer({
      Name: name,
      Type: params.Type,
      Scheme: params.Scheme,
      ...subnetInput(params),
      SecurityGroups: params.SecurityGroups,
      IpAddressType: params.IpAddressType,
      CustomerOwnedIpv4Pool: params.CustomerOwnedIpv4Pool,
      EnablePrefixForIpv6SourceNat: params.EnablePrefixForIpv6SourceNat,
      IpamPools: params.IpamPools,
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    if (matchError(error)?.kind === "already exists") {
      throw new Error(taken, { cause: error });
    }
    throw createError(error, context);
  }
  return onlyArn(
    "load balancer",
    output.LoadBalancers?.map((entry) => entry.LoadBalancerArn),
  );
}

async function nameIsTaken(name: string): Promise<boolean> {
  try {
    const { LoadBalancers } =
      await elasticLoadBalancingV2Client().describeLoadBalancers({
        Names: [name],
      });
    return Boolean(LoadBalancers?.length);
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return false;
    throw mapToStandardError(error, { known });
  }
}

const needsConfiguring = (params: Params) =>
  Object.keys(params.Attributes ?? {}).length > 0 ||
  params.EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic !== undefined;

/**
 * Sets what the create call doesn't take. AWS doesn't say whether that works
 * before the load balancer is active, so a refusal before then isn't final.
 */
async function configureNewLoadBalancer(
  key: ElasticLoadBalancingV2LoadBalancerKey,
  params: Params,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const client = elasticLoadBalancingV2Client();
  const {
    SecurityGroups,
    EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: enforce,
  } = params;
  try {
    if (SecurityGroups && enforce) {
      await client.setSecurityGroups({
        ...key,
        SecurityGroups,
        EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: enforce,
      });
    }
    await setAttributes(key, {}, params.Attributes);
  } catch (error) {
    if (ResourceOperationPendingError.is(error)) throw error;
    const { State } = await describe(key);
    if (State?.Code !== "provisioning") throw error;
    throw waiting("the load balancer, which is provisioning", context);
  }
}

/** Sends the attributes that differ from the live ones. */
async function setAttributes(
  key: ElasticLoadBalancingV2LoadBalancerKey,
  live: Attributes,
  wanted: Attributes = {},
): Promise<void> {
  // A request takes 20 attributes. The ones of a feature stay next to each
  // other, because AWS checks a bucket together with the switch that uses it.
  // Deletion protection comes last, so that a new load balancer whose other
  // attributes AWS refuses can still be deleted.
  const attributes = attributeList(changedAttributes(live, wanted)).sort(
    (a, b) =>
      Number(a.Key === PROTECTION) - Number(b.Key === PROTECTION) ||
      a.Key.localeCompare(b.Key),
  );
  for (let start = 0; start < attributes.length; start += 20) {
    await elasticLoadBalancingV2Client().modifyLoadBalancerAttributes({
      ...key,
      Attributes: attributes.slice(start, start + 20),
    });
  }
}

// The client has a plain string for the value of a read.
const enforcement = (live: Live) =>
  live.EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic as ElasticLoadBalancingV2LoadBalancerUpdateParams["EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic"];

const subnetIds = (live: Live): string[] =>
  (live.AvailabilityZones ?? []).flatMap(({ SubnetId }) => SubnetId ?? []);

/** The subnets of a request, which takes one of the two forms. */
const subnetInput = ({
  Subnets,
  SubnetMappings = [],
}: ElasticLoadBalancingV2LoadBalancerUpdateParams) =>
  Subnets ? { Subnets } : { SubnetMappings };

const wantedSubnets = (
  params: ElasticLoadBalancingV2LoadBalancerUpdateParams,
): string[] =>
  params.Subnets ??
  params.SubnetMappings?.map(({ SubnetId }) => SubnetId) ??
  [];

/** The first subnet that the change removes, if plan knows all of them. */
function lostSubnet(
  previous: ElasticLoadBalancingV2LoadBalancerUpdateParams,
  desired: ElasticLoadBalancingV2LoadBalancerUpdateParams,
): string | undefined {
  const wanted: unknown[] = isUnknownAfterApply(desired.Subnets)
    ? [desired.Subnets]
    : wantedSubnets(desired);
  if (wanted.some(isUnknownAfterApply)) return undefined;
  return wantedSubnets(previous).find((id) => !wanted.includes(id));
}

/**
 * Returns the config's mappings if the load balancer is in the same subnets. AWS
 * returns the addresses in another form, so deploy doesn't compare them.
 */
function observedMappings(
  subnets: string[],
  wanted: ElasticLoadBalancingV2SubnetMapping[],
): ElasticLoadBalancingV2SubnetMapping[] {
  const same =
    subnets.length === wanted.length &&
    wanted.every(({ SubnetId }) => subnets.includes(SubnetId));
  return same ? wanted : subnets.map((SubnetId) => ({ SubnetId }));
}

async function describe(
  key: ElasticLoadBalancingV2LoadBalancerKey,
): Promise<Live> {
  const live = await readOrMissing(NAME, () =>
    findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingV2Client().describeLoadBalancers(
          { LoadBalancerArns: [key.LoadBalancerArn], Marker },
        );
        return { entries: page.LoadBalancers, next: page.NextMarker };
      },
      (entry) => [entry.LoadBalancerArn],
      [key.LoadBalancerArn],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const liveAttributes = (key: ElasticLoadBalancingV2LoadBalancerKey) =>
  readAttributes(NAME, () =>
    elasticLoadBalancingV2Client().describeLoadBalancerAttributes(key),
  );

async function deleteLoadBalancer(
  key: ElasticLoadBalancingV2LoadBalancerKey,
): Promise<void> {
  try {
    await elasticLoadBalancingV2Client().deleteLoadBalancer(key);
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    if (known?.kind !== "refused") throw mapToStandardError(error, { known });
    throw new ResourceDeletionRefusedError(
      `AWS refused to delete the load balancer: ${(error as Error).message} If it has deletion protection, set the attribute ${PROTECTION} to "false" and deploy, then try again.`,
      { cause: error },
    );
  }
}
