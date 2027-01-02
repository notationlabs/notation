// Checking level: standard
import * as v from "valibot";
import { randomUUID } from "node:crypto";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type { ModifyVpcEndpointInput } from "@notation/blueprints-aws-ec2";
import type { VpcEndpoint } from "@notation/blueprints-aws-ec2/vpc-endpoint";
import { ec2Client } from "src/resources/ec2/client";
import { EC2SecurityGroup } from "src/resources/ec2/ec2-security-group";
import { EC2Subnet } from "src/resources/ec2/ec2-subnet";
import { EC2Vpc } from "src/resources/ec2/ec2-vpc";
import {
  createError,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { samePolicy } from "src/resources/s3-policy-document";
import type {
  ConditionValue,
  PolicyPrincipal,
} from "src/resources/templates/iam.policy";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/vpc-endpoint"),
  )
).values;

/** A statement of an endpoint policy, which says who it applies to. */
export type EC2VpcEndpointPolicyStatement = {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Principal?: PolicyPrincipal;
  NotPrincipal?: PolicyPrincipal;
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  NotResource?: string | string[];
  Condition?: Record<string, Record<string, ConditionValue | ConditionValue[]>>;
};

export type EC2VpcEndpointPolicyDocument = {
  Version: "2012-10-17" | "2008-10-17";
  Id?: string;
  Statement: EC2VpcEndpointPolicyStatement[];
};

export type EC2VpcEndpointUpdateParams = {
  PolicyDocument?: EC2VpcEndpointPolicyDocument | null;
  RouteTableIds?: string[];
  SubnetIds?: string[];
  SecurityGroupIds?: string[];
  IpAddressType?: (typeof values)["IpAddressType"][number];
  DnsOptions?: v.InferOutput<typeof dnsOptions>;
  PrivateDnsEnabled?: boolean;
  Tags?: Record<string, string>;
};

export type EC2VpcEndpointCreateParams = EC2VpcEndpointUpdateParams & {
  VpcId: string;
  VpcEndpointType?: (typeof values)["VpcEndpointType"][number];
  ServiceName?: string;
  ServiceRegion?: string;
  ServiceNetworkArn?: string;
  ResourceConfigurationArn?: string;
};

export type EC2VpcEndpointSchema = {
  Key: { VpcEndpointId: string };
  CreateParams: EC2VpcEndpointCreateParams;
  UpdateParams: EC2VpcEndpointUpdateParams;
  ReadResult: {
    State?: string;
    DnsEntries?: { DnsName?: string; HostedZoneId?: string }[];
    NetworkInterfaceIds?: string[];
  };
};

const ec2VpcEndpoint = resource<EC2VpcEndpointSchema>({
  type: "aws/ec2/EC2VpcEndpoint",
  provider: "@notation/aws/resources/ec2",
  // A gateway endpoint has no address of its own.
  deletes: ({ VpcEndpointType }) =>
    (VpcEndpointType ?? "Gateway") === "Gateway"
      ? false
      : "the DNS names and IP addresses of the endpoint",
  // EC2 refuses to delete these while the endpoint is in them. A gateway
  // endpoint leaves the route table that it is removed with.
  blocksDeleteOf: [EC2Vpc.type, EC2Subnet.type, EC2SecurityGroup.type],
  readLagsCreate: true,
});

const oneOrMore = v.union([
  v.string(),
  v.pipe(v.array(v.string()), v.minLength(1)),
]);
const principal = v.union([v.literal("*"), v.record(v.string(), oneOrMore)]);
const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const statement = v.pipe(
  v.strictObject({
    Sid: v.optional(v.string()),
    Effect: v.picklist(["Allow", "Deny"]),
    Principal: v.optional(principal),
    NotPrincipal: v.optional(principal),
    Action: v.optional(oneOrMore),
    NotAction: v.optional(oneOrMore),
    Resource: v.optional(oneOrMore),
    NotResource: v.optional(oneOrMore),
    Condition: v.optional(
      v.record(
        v.string(),
        v.record(
          v.string(),
          v.union([conditionValue, v.array(conditionValue)]),
        ),
      ),
    ),
  }),
  v.check(
    (entry) =>
      (["Principal", "Action", "Resource"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected a Principal, an Action and a Resource, or their Not forms",
  ),
);

const policyDocument = v.pipe(
  v.strictObject({
    Version: v.picklist(["2012-10-17", "2008-10-17"]),
    Id: v.optional(v.string()),
    Statement: v.pipe(v.array(statement), v.minLength(1)),
  }),
  v.check(
    (document) => JSON.stringify(document).length <= 20_480,
    "Expected a policy of at most 20,480 characters",
  ),
);

const dnsOptions = v.strictObject({
  DnsRecordIpType: v.optional(v.picklist(values["DnsOptions.DnsRecordIpType"])),
  PrivateDnsOnlyForInboundResolverEndpoint: v.optional(v.boolean()),
  PrivateDnsPreference: v.optional(v.string()),
  PrivateDnsSpecifiedDomains: v.optional(
    v.pipe(v.array(v.string()), v.maxLength(10)),
  ),
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const ids = v.array(v.string());

const ec2VpcEndpointSchema = ec2VpcEndpoint.defineSchema({
  VpcEndpointId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  VpcId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** An `Interface` endpoint costs money for each hour. A `Gateway` one is free. */
  VpcEndpointType: {
    ...fixed,
    value: v.picklist(values.VpcEndpointType),
    default: "Gateway",
  },
  /** Such as `com.amazonaws.eu-west-2.s3`. */
  ServiceName: { ...fixed, value: v.string() },
  ServiceRegion: { ...fixed, value: v.string() },
  ServiceNetworkArn: { ...fixed, value: v.string() },
  ResourceConfigurationArn: { ...fixed, value: v.string() },
  /**
   * Who can use which resources through the endpoint. `null`, or no value,
   * means AWS's own policy, which allows everything.
   */
  PolicyDocument: {
    ...optional,
    value: v.nullable(policyDocument),
    default: null,
  },
  /** The route tables that send traffic to a gateway endpoint. */
  RouteTableIds: { ...optional, value: ids, default: [] },
  /** The subnets in which the endpoint has a network interface. */
  SubnetIds: { ...optional, value: ids, default: [] },
  /** EC2 uses the default group of the VPC if it is left out. */
  SecurityGroupIds: { ...optional, value: v.pipe(ids, v.minLength(1)) },
  IpAddressType: { ...optional, value: v.picklist(values.IpAddressType) },
  DnsOptions: { ...optional, value: dnsOptions },
  /** Whether the public DNS name of the service leads to the endpoint. */
  PrivateDnsEnabled: { ...optional, value: v.boolean() },
  Tags: { ...optional, value: tagsValue, default: {} },
  /**
   * In small letters. `pendingacceptance` means that the owner of the service
   * still has to accept the endpoint.
   */
  State: { propertyType: "computed", presence: "optional", value: v.string() },
  DnsEntries: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(
      v.object({
        DnsName: v.optional(v.string()),
        HostedZoneId: v.optional(v.string()),
      }),
    ),
  },
  NetworkInterfaceIds: {
    propertyType: "computed",
    presence: "optional",
    value: ids,
  },
} as const);

/**
 * A private way from a VPC to a service. EC2 can have several endpoints for
 * the same service, so deploy always makes a new one. Delete waits until the
 * endpoint is gone, and succeeds when it already is.
 *
 * Follows the blueprint `aws/ec2/vpc-endpoint` at version 1.1.0.
 */
export const EC2VpcEndpoint = ec2VpcEndpointSchema.defineOperations({
  create: async ({ PolicyDocument, Tags, ...params }, context) => {
    try {
      const { VpcEndpoint } = await ec2Client().createVpcEndpoint({
        ...params,
        // A repeat of the same request by the client makes no second endpoint.
        ClientToken: randomUUID(),
        PolicyDocument: PolicyDocument
          ? JSON.stringify(PolicyDocument)
          : undefined,
        TagSpecifications: tagSpecifications(Tags, "vpc-endpoint"),
      });
      const VpcEndpointId = VpcEndpoint?.VpcEndpointId;
      if (!VpcEndpointId) {
        throw new Error(
          "EC2 returned no ID for the endpoint. Check the endpoints of the VPC before you deploy again.",
        );
      }
      return { VpcEndpointId };
    } catch (error) {
      throw createError(error, context);
    }
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key, context, params) => {
    const endpoint = await describe(key.VpcEndpointId);
    checkState(key.VpcEndpointId, endpoint, context);
    return {
      ...key,
      ...readSettings(endpoint, params),
      Tags: tagsOfList(endpoint.Tags, "Key", "Value"),
      State: stateOf(endpoint),
      DnsEntries: endpoint.DnsEntries?.map(({ DnsName, HostedZoneId }) => ({
        DnsName,
        HostedZoneId,
      })),
      NetworkInterfaceIds: endpoint.NetworkInterfaceIds,
    };
  },

  update: async (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      const endpoint = await describe(key.VpcEndpointId);
      checkState(key.VpcEndpointId, endpoint, context);
      if (!context?.updated) {
        const request = changes(endpoint, params);
        if (Object.keys(request).length > 0) {
          try {
            await ec2Client().modifyVpcEndpoint({ ...key, ...request });
          } catch (error) {
            throw mapToStandardError(error);
          }
          throw waiting(`EC2 to change ${key.VpcEndpointId}`, context, {
            updated: true,
          });
        }
      }
      if ("Tags" in patch) {
        const current = tagsOfList(endpoint.Tags, "Key", "Value");
        await setTags(key.VpcEndpointId, current, params.Tags ?? {});
      }
    }),

  delete: async ({ VpcEndpointId }, _state, context) =>
    keepContext(context, async () => {
      if (!context?.deleting) {
        await remove(async () => {
          const { Unsuccessful } = await ec2Client().deleteVpcEndpoints({
            VpcEndpointIds: [VpcEndpointId],
          });
          const failure = Unsuccessful?.[0]?.Error;
          if (failure && !failure.Code?.endsWith(".NotFound")) {
            throw new Error(
              `EC2 couldn't delete ${VpcEndpointId}: ${failure.Message} (${failure.Code}).`,
            );
          }
        });
      }
      try {
        await describe(VpcEndpointId, { deleting: true });
      } catch (error) {
        if (ResourceNotFoundError.is(error)) return;
        throw error;
      }
      throw waiting(`EC2 to delete ${VpcEndpointId}`, context, {
        deleting: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing the endpoint would cut off its traffic until the new one is ready, and give it other addresses. Declare another endpoint with a new ID, move the traffic to it, then remove this one.";
    }
    const removed =
      desired && removedMember(unresettable(previous), unresettable(desired));
    return (
      removed &&
      `EC2 has no documented way to reset ${removed}. Set it to the value that you want instead of removing it.`
    );
  },
});

export type EC2VpcEndpointInstance = InstanceType<typeof EC2VpcEndpoint>;

type Params = EC2VpcEndpointUpdateParams;
type Endpoint = Awaited<ReturnType<typeof describe>>;

/** Reads an endpoint, and counts one that is being deleted as missing. */
async function describe(
  id: string,
  { deleting = false }: { deleting?: boolean } = {},
) {
  const endpoint = await readOne("The VPC endpoint", async () => {
    const { VpcEndpoints } = await ec2Client().describeVpcEndpoints({
      VpcEndpointIds: [id],
    });
    return VpcEndpoints;
  });
  const gone = deleting ? ["deleted"] : ["deleting", "deleted"];
  if (gone.includes(stateOf(endpoint))) {
    throw new ResourceNotFoundError("The VPC endpoint is being deleted");
  }
  return endpoint;
}

// The blueprint lists the states with a capital, and EC2 returns small letters.
const stateOf = ({ State }: { State?: string }) => (State ?? "").toLowerCase();

function checkState(
  id: string,
  endpoint: Endpoint,
  context: Parameters<typeof waiting>[1],
): void {
  const state = stateOf(endpoint);
  if (state === "pending") throw waiting(`${id}, which is pending`, context);
  if (["failed", "rejected", "expired"].includes(state)) {
    const reason = endpoint.LastError?.Message ?? endpoint.FailureReason;
    throw new Error(
      `EC2 reports the state ${state} for ${id}${reason ? `: ${reason}` : ""}. Correct the cause and delete the endpoint in AWS. The next deploy then creates it again.`,
    );
  }
}

/** The policy of an endpoint that was made without one. */
const fullAccess = (
  Version: EC2VpcEndpointPolicyDocument["Version"],
): EC2VpcEndpointPolicyDocument => ({
  Version,
  Statement: [{ Effect: "Allow", Principal: "*", Action: "*", Resource: "*" }],
});

const isFullAccess = (policy: EC2VpcEndpointPolicyDocument) =>
  (["2008-10-17", "2012-10-17"] as const).some((version) =>
    samePolicy(policy, fullAccess(version)),
  );

/**
 * Returns the policy of config if EC2's one means the same, because EC2
 * writes a policy in its own way. `null` stands for EC2's default policy.
 */
function readPolicy(
  text: string | undefined,
  declared: Params["PolicyDocument"],
): EC2VpcEndpointPolicyDocument | null {
  const policy: EC2VpcEndpointPolicyDocument | null = text
    ? JSON.parse(text)
    : null;
  if (!policy) return null;
  if (declared && !isUnknownAfterApply(declared)) {
    try {
      if (samePolicy(policy, declared)) return declared;
    } catch {
      // At plan, a part of the policy of config can still be unknown.
    }
    return policy;
  }
  return isFullAccess(policy) ? null : policy;
}

/** The settings as config would declare them. */
function readSettings(
  endpoint: Endpoint,
  params: Partial<Params> | undefined,
): Params {
  // The type of the client leaves out the members of a group.
  const groups: VpcEndpoint["Groups"] = endpoint.Groups;
  const read = {
    PolicyDocument: readPolicy(endpoint.PolicyDocument, params?.PolicyDocument),
    RouteTableIds: endpoint.RouteTableIds ?? [],
    SubnetIds: endpoint.SubnetIds ?? [],
    // EC2 fills in the others, and the default depends on the service.
    SecurityGroupIds:
      params?.SecurityGroupIds &&
      (groups ?? []).flatMap((group) => group.GroupId ?? []),
    IpAddressType: params?.IpAddressType && endpoint.IpAddressType,
    DnsOptions: onlyDeclared(endpoint.DnsOptions, params?.DnsOptions),
    PrivateDnsEnabled:
      params?.PrivateDnsEnabled === undefined
        ? undefined
        : endpoint.PrivateDnsEnabled,
  };
  return inConfigOrder(read, params, [
    "RouteTableIds",
    "SubnetIds",
    "SecurityGroupIds",
    "DnsOptions.PrivateDnsSpecifiedDomains",
  ]) as Params;
}

/** ModifyVpcEndpoint adds to and removes from a list, and keeps the rest. */
function changes(
  endpoint: Endpoint,
  params: Params,
): Omit<ModifyVpcEndpointInput, "VpcEndpointId"> {
  const live = readSettings(endpoint, params);
  const request: Omit<ModifyVpcEndpointInput, "VpcEndpointId"> = {};
  for (const [name, Add, Remove] of [
    ["RouteTableIds", "AddRouteTableIds", "RemoveRouteTableIds"],
    ["SubnetIds", "AddSubnetIds", "RemoveSubnetIds"],
    ["SecurityGroupIds", "AddSecurityGroupIds", "RemoveSecurityGroupIds"],
  ] as const) {
    const current = live[name] ?? [];
    const wanted = params[name] ?? [];
    const added = wanted.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !wanted.includes(id));
    if (added.length > 0) request[Add] = added;
    if (removed.length > 0) request[Remove] = removed;
  }
  const policy = params.PolicyDocument ?? null;
  if (!sameValue(live.PolicyDocument, policy)) {
    if (policy) request.PolicyDocument = JSON.stringify(policy);
    else request.ResetPolicy = true;
  }
  if (live.IpAddressType !== params.IpAddressType) {
    request.IpAddressType = params.IpAddressType;
  }
  if (!sameValue(live.DnsOptions, params.DnsOptions)) {
    request.DnsOptions = params.DnsOptions;
  }
  if (live.PrivateDnsEnabled !== params.PrivateDnsEnabled) {
    request.PrivateDnsEnabled = params.PrivateDnsEnabled;
  }
  return request;
}

const unresettable = ({
  SecurityGroupIds,
  IpAddressType,
  DnsOptions,
  PrivateDnsEnabled,
}: Partial<Params>) => ({
  SecurityGroupIds,
  IpAddressType,
  DnsOptions,
  PrivateDnsEnabled,
});
