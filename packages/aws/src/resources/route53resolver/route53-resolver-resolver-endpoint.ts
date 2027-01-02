// Checking level: untested
import * as v from "valibot";
import type {
  GetResolverEndpointOutput,
  ListResolverEndpointIpAddressesOutput,
  UpdateResolverEndpointInput,
} from "@notation/blueprints-aws-route53resolver";
import { isUnknownAfterApply, resource, sameValue } from "@notation/resource";
import { change, readOrMissing, removedParam } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { waiting } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";
import {
  allEntries,
  createOnce,
  deleteAndWait,
  id,
  inSteps,
  nameValue,
  readTags,
  resolverTags,
  writeTags,
  type Context,
} from "./shared";

const NAME = "Route53ResolverResolverEndpoint";

const values = (
  await optionalPackage(
    "route53resolver",
    () => import("@notation/blueprints-aws-route53resolver/resolver-endpoint"),
  )
).values;

const address = v.strictObject({
  SubnetId: v.pipe(
    v.string(),
    v.regex(/^subnet-[0-9a-f]+$/, "Expected the ID of a subnet"),
  ),
  /** An IPv4 address of the subnet. AWS chooses one if you leave it out. */
  Ip: v.optional(v.pipe(v.string(), v.ipv4())),
  /** An IPv6 address of the subnet. AWS chooses one if you leave it out. */
  Ipv6: v.optional(v.pipe(v.string(), v.ipv6())),
});
type Address = v.InferOutput<typeof address>;

/** One form for an IPv6 address, which can be written in many ways. */
const canonicalIpv6 = (ip: string) => new URL(`http://[${ip}]`).hostname;
const ipsOf = ({ Ip, Ipv6 }: { Ip?: string; Ipv6?: string }) => [
  ...(Ip ? [Ip] : []),
  ...(Ipv6 ? [canonicalIpv6(Ipv6)] : []),
];

export type Route53ResolverResolverEndpointKey = { Id: string };
export type Route53ResolverResolverEndpointUpdateParams = {
  Name?: string;
  IpAddresses: Address[];
  ResolverEndpointType?: (typeof values)["ResolverEndpointType"][number];
  Protocols?: (typeof values)["Protocols"][number][];
  RniEnhancedMetricsEnabled?: boolean;
  TargetNameServerMetricsEnabled?: boolean;
  Dns64Enabled?: boolean;
  Ipv6InternetAccessEnabled?: boolean;
  Tags?: Tags;
};
export type Route53ResolverResolverEndpointCreateParams = {
  Direction: (typeof values)["Direction"][number];
  SecurityGroupIds: string[];
  OutpostArn?: string;
  PreferredInstanceType?: string;
} & Route53ResolverResolverEndpointUpdateParams;
export type Route53ResolverResolverEndpointSchema = {
  Key: Route53ResolverResolverEndpointKey;
  CreateParams: Route53ResolverResolverEndpointCreateParams;
  UpdateParams: Route53ResolverResolverEndpointUpdateParams;
  ReadResult: {
    Arn: string;
    HostVPCId: string;
    AttachedIpAddresses: LiveAddressOutput[];
  };
};

type Params = Route53ResolverResolverEndpointCreateParams;
type LiveAddressOutput = {
  IpId: string;
  SubnetId: string;
  Ip?: string;
  Ipv6?: string;
};

/** What UpdateResolverEndpoint can change. */
const SETTINGS = [
  "Name",
  "ResolverEndpointType",
  "Protocols",
  "RniEnhancedMetricsEnabled",
  "TargetNameServerMetricsEnabled",
  "Dns64Enabled",
  "Ipv6InternetAccessEnabled",
] as const;

/** The directions that take a setting. Every direction takes the others. */
const ONLY_FOR: { [Name in keyof Params]?: Params["Direction"][] } = {
  TargetNameServerMetricsEnabled: ["OUTBOUND"],
  Ipv6InternetAccessEnabled: ["OUTBOUND"],
  Dns64Enabled: ["INBOUND"],
};

const flag = {
  propertyType: "param",
  presence: "optional",
  value: v.boolean(),
} as const;

/**
 * Untested. Replacement is disabled. An endpoint that takes DNS queries from
 * another network, or sends queries there. AWS charges for each of its IP
 * addresses by the hour. An update adds new addresses before it removes the old
 * ones.
 *
 * Follows the blueprint `aws/route53resolver/resolver-endpoint` at version 1.0.0.
 */
export const Route53ResolverResolverEndpoint =
  resource<Route53ResolverResolverEndpointSchema>({
    type: "aws/route53resolver/Route53ResolverResolverEndpoint",
    provider: "@notation/aws/resources/route53resolver",
    deletes: "IP addresses that other DNS servers and firewalls can refer to",
    untested: true,
  })
    .defineSchema({
      /**
       * `INBOUND` takes queries from another network, and `OUTBOUND` sends
       * queries there.
       */
      Direction: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.picklist(values.Direction),
      },
      /** The security groups, which have to allow TCP and UDP for DNS. */
      SecurityGroupIds: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.pipe(v.array(id), v.minLength(1)),
      },
      /** From 2 to 20 addresses. Use subnets in different zones. */
      IpAddresses: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(
          v.array(address),
          v.minLength(2, "Expected at least 2 addresses"),
          v.maxLength(20),
          v.check((list) => {
            const ips = list.flatMap(ipsOf);
            return new Set(ips).size === ips.length;
          }, "Expected each IP address once"),
        ),
      },
      Name: {
        propertyType: "param",
        presence: "optional",
        value: nameValue,
      },
      ResolverEndpointType: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.ResolverEndpointType),
      },
      /** AWS uses `Do53` if you leave it out. */
      Protocols: {
        propertyType: "param",
        presence: "optional",
        value: v.pipe(
          v.array(v.picklist(values.Protocols)),
          v.minLength(1),
          v.maxLength(2),
          v.check(
            (list) => new Set(list).size === list.length,
            "Expected each protocol once",
          ),
        ),
      },
      /** Turns on detailed metrics for each address, which can cost more. */
      RniEnhancedMetricsEnabled: flag,
      /** Turns on metrics for the DNS servers of an `OUTBOUND` endpoint. */
      TargetNameServerMetricsEnabled: flag,
      /** Turns on DNS64 for an `INBOUND` endpoint. */
      Dns64Enabled: flag,
      /** Lets an `OUTBOUND` endpoint reach the internet over IPv6. */
      Ipv6InternetAccessEnabled: flag,
      /** The Outpost of the endpoint. Needs `PreferredInstanceType`. */
      OutpostArn: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.pipe(
          v.string(),
          v.regex(
            /^arn:aws([a-z-]+)?:outposts:[a-z\d-]+:\d{12}:outpost\/op-[a-f0-9]{17}$/,
            "Expected the ARN of an Outpost",
          ),
        ),
      },
      PreferredInstanceType: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
      },
      Tags: {
        propertyType: "param",
        presence: "optional",
        value: resolverTags,
        default: {},
      },
      /** The ID, which a Resolver rule refers to. */
      Id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Arn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      HostVPCId: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      /** The addresses that the endpoint has, with those that AWS chose. */
      AttachedIpAddresses: {
        propertyType: "computed",
        presence: "required",
        value: v.array(
          v.object({
            IpId: v.string(),
            SubnetId: v.string(),
            Ip: v.optional(v.string()),
            Ipv6: v.optional(v.string()),
          }),
        ),
      },
    } as const)
    .defineOperations({
      create: async ({ Tags, ...params }, context) => {
        const { Id } = await createOnce(
          `the Resolver endpoint ${params.Name ?? ""}`.trim(),
          context,
          {
            find: findByToken,
            send: async (CreatorRequestId) =>
              (
                await route53ResolverClient().createResolverEndpoint({
                  ...params,
                  CreatorRequestId,
                  Tags: tagList(Tags, "Key", "Value"),
                })
              ).ResolverEndpoint,
          },
        );
        return { Id };
      },

      // The direction, the security groups and the Outpost can't change, so a
      // read leaves them out.
      read: async ({ Id }, context, params) => {
        const live = await getEndpoint(Id);
        checkChanging(Id, live, context);
        const addresses = await listAddresses(Id);
        const settings = inConfigOrder(
          {
            ...(Object.fromEntries(
              SETTINGS.flatMap((name) =>
                live[name] === undefined ? [] : [[name, live[name]]],
              ),
            ) as Partial<Params>),
            IpAddresses: observedAddresses(params?.IpAddresses, addresses),
          },
          params,
          ["Protocols"],
        );
        // If config asks for something else, its update might repair this.
        const asWanted =
          !params ||
          [...SETTINGS, "IpAddresses" as const].every(
            (name) =>
              params[name] === undefined ||
              sameValue(params[name], settings[name]),
          );
        if (live.Status === "ACTION_NEEDED" && asWanted) {
          throw needsAction(Id, live, addresses);
        }
        return {
          Id,
          Arn: live.Arn,
          HostVPCId: live.HostVPCId,
          ...settings,
          AttachedIpAddresses: addresses.map(addressOutput),
          Tags: await readTags(NAME, live.Arn),
        };
      },

      update: ({ Id }, patch, params, _state, context) =>
        inSteps<Step>(nameOf(Id), context, {
          settle: async (left) => {
            const live = await getEndpoint(Id);
            checkChanging(Id, live, context);
            if (!left) return;
            const addresses = await listAddresses(Id);
            checkAddresses(Id, addresses, left, context);
            if (left.length === 0 && live.Status === "ACTION_NEEDED") {
              throw needsAction(Id, live, addresses);
            }
          },
          plan: async (left) => {
            const live = await getEndpoint(Id);
            const addresses = await listAddresses(Id);
            // The settings are not sent again if an earlier step sent them.
            const sent = left && !left.some((step) => "settings" in step);
            const open = Object.fromEntries(
              Object.entries(patch).filter(
                ([name]) => !sent || !SETTINGS.some((other) => other === name),
              ),
            );
            return planOf(live, addresses, open, params);
          },
          send: (step) => sendStep(Id, step, params),
          // AWS would choose one more address, or not find the old one.
          notTwice: (step) => "add" in step || "remove" in step,
        }),

      delete: ({ Id }, _state, context) =>
        deleteAndWait(nameOf(Id), context, {
          read: () => getEndpoint(Id),
          changing: ["CREATING", "UPDATING"],
          remove: () =>
            route53ResolverClient().deleteResolverEndpoint({
              ResolverEndpointId: Id,
            }),
          advice: "Delete the Resolver rules that use it, then try again.",
        }),

      rejectChange: (previous, desired, { replace }) => {
        if (replace || !desired) return undefined;
        const removed = removedParam(previous, desired, SETTINGS);
        if (removed) {
          return `AWS doesn't say how an update removes ${removed}. Set the value that you want instead of removing it.`;
        }
        const before = previous.ResolverEndpointType;
        const after = desired.ResolverEndpointType;
        if (
          before &&
          after &&
          !isUnknownAfterApply(after) &&
          isRefusedType(before, after)
        ) {
          return refusedType;
        }
        // If config had no Protocols, only the update knows the live ones.
        const old = previous.Protocols;
        const next = desired.Protocols;
        return Array.isArray(old) &&
          Array.isArray(next) &&
          !next.some(isUnknownAfterApply)
          ? protocolSwitch(old, next)
          : undefined;
      },

      deriveParams: ({ config }) => {
        const problem = problemOf(config);
        if (problem) throw new Error(problem);
        return {};
      },
    });

export type Route53ResolverResolverEndpointInstance = InstanceType<
  typeof Route53ResolverResolverEndpoint
>;

type Live = GetResolverEndpointOutput["ResolverEndpoint"];
type LiveAddress = ListResolverEndpointIpAddressesOutput["IpAddresses"][number];
type Step =
  | { settings: Omit<UpdateResolverEndpointInput, "ResolverEndpointId"> }
  | { add: Address }
  | { remove: string }
  | { tagsOf: string };

const nameOf = (Id: string) => `the Resolver endpoint ${Id}`;

const isRefusedType = (before: string, after: string) =>
  before !== after && [before, after].includes("IPV6");
const refusedType =
  "AWS can change the ResolverEndpointType only between IPV4 and DUALSTACK. Declare another endpoint with its own ID, move your traffic to it, and then remove this one.";

/** Why the protocols can't change at once: no old one would be left. */
const protocolSwitch = (old: string[], next: string[]) =>
  next.some((name) => old.includes(name))
    ? undefined
    : `This would end ${old.join(" and ")} in the same moment as ${next.join(" and ")} starts. Deploy both first, move your traffic, and then remove the old protocol.`;

const getEndpoint = async (ResolverEndpointId: string) =>
  (
    await readOrMissing(NAME, () =>
      route53ResolverClient().getResolverEndpoint({ ResolverEndpointId }),
    )
  ).ResolverEndpoint;

const listAddresses = (ResolverEndpointId: string) =>
  readOrMissing(NAME, () =>
    allEntries(async (NextToken) => {
      const page =
        await route53ResolverClient().listResolverEndpointIpAddresses({
          ResolverEndpointId,
          NextToken,
        });
      return { entries: page.IpAddresses, next: page.NextToken };
    }),
  );

async function findByToken(token: string) {
  const endpoints = await allEntries(async (NextToken) => {
    const page = await route53ResolverClient().listResolverEndpoints({
      NextToken,
    });
    return { entries: page.ResolverEndpoints, next: page.NextToken };
  });
  return endpoints.find(({ CreatorRequestId }) => CreatorRequestId === token);
}

function checkChanging(Id: string, live: Live, context: Context): void {
  if (live.Status === "OPERATIONAL" || live.Status === "ACTION_NEEDED") return;
  throw waiting(
    `${nameOf(Id)}, which is ${live.Status}${live.StatusMessage ? `: ${live.StatusMessage}` : ""}`,
    context,
  );
}

const addressOutput = ({ IpId, SubnetId, Ip, Ipv6 }: LiveAddress) => ({
  IpId,
  SubnetId,
  ...(Ip && { Ip }),
  ...(Ipv6 && { Ipv6 }),
});

const describeAddress = (live: LiveAddress) =>
  `${ipsOf(live).join(" and ") || live.IpId} in ${live.SubnetId} is ${live.Status}${live.StatusMessage ? `: ${live.StatusMessage}` : ""}`;

const needsAction = (Id: string, live: Live, addresses: LiveAddress[]) =>
  new Error(
    `AWS reports ACTION_NEEDED for ${nameOf(Id)}. ${[
      live.StatusMessage,
      ...addresses
        .filter(({ Status }) => Status !== "ATTACHED")
        .map(describeAddress),
    ]
      .filter(Boolean)
      .join(
        " ",
      )} Repair it in AWS, or change its IpAddresses, and deploy again.`,
  );

const neverAttached = ({ Status }: LiveAddress) =>
  Status.startsWith("FAILED_CREATION");

const MOVING = [
  "CREATING",
  "ATTACHING",
  "REMAP_DETACHING",
  "REMAP_ATTACHING",
  "DETACHING",
  "DELETING",
  "UPDATING",
];

/** Waits for the addresses, and throws if AWS couldn't add or change one. */
function checkAddresses(
  Id: string,
  addresses: LiveAddress[],
  left: Step[],
  context: Context,
): void {
  const moving = addresses.find(({ Status }) => MOVING.includes(Status));
  if (moving) throw waiting(`an address: ${describeAddress(moving)}`, context);
  const toRemove = left.flatMap((step) =>
    "remove" in step ? [step.remove] : [],
  );
  const failed = addresses.find(
    (live) =>
      (neverAttached(live) ||
        live.Status === "UPDATE_FAILED" ||
        live.Status === "DELETE_FAILED_FAS_EXPIRED") &&
      !toRemove.includes(live.IpId),
  );
  if (!failed) return;
  throw new Error(
    `AWS couldn't change the addresses of ${nameOf(Id)}. ${describeAddress(failed)} Deploy stopped before it removed any other address. Fix the cause and deploy again.`,
  );
}

/** Whether a live address is what the entry of config asks for. */
const fits = (wanted: Address, live: LiveAddress, withoutIpv6 = false) =>
  wanted.SubnetId === live.SubnetId &&
  (!wanted.Ip || wanted.Ip === live.Ip) &&
  (!wanted.Ipv6 ||
    (live.Ipv6
      ? canonicalIpv6(wanted.Ipv6) === canonicalIpv6(live.Ipv6)
      : withoutIpv6));

/**
 * Finds the live address for each entry of config. The entries that name an
 * address come first, and each of the others gets any other one of its subnet.
 */
function matchAddresses(
  wanted: Address[],
  live: LiveAddress[],
  withoutIpv6 = false,
) {
  const extra = live.filter((entry) => !neverAttached(entry));
  const broken = live.filter(neverAttached);
  const pairs: [Address, LiveAddress][] = [];
  const missing: Address[] = [];
  const exact = (entry: Address) => ipsOf(entry).length;
  for (const entry of [...wanted].sort((a, b) => exact(b) - exact(a))) {
    const index = extra.findIndex((other) => fits(entry, other, withoutIpv6));
    if (index === -1) missing.push(entry);
    else pairs.push([entry, extra.splice(index, 1)[0]!]);
  }
  return { pairs, missing, extra, broken };
}

/** Returns the addresses of config if the endpoint has just those. */
function observedAddresses(
  wanted: Address[] | undefined,
  live: LiveAddress[],
): Address[] {
  const full = live.map(({ SubnetId, Ip, Ipv6 }) => ({
    SubnetId,
    ...(Ip && { Ip }),
    ...(Ipv6 && { Ipv6 }),
  }));
  if (!Array.isArray(wanted)) return full;
  const { missing, extra, broken } = matchAddresses(wanted, live);
  return missing.length + extra.length + broken.length === 0 ? wanted : full;
}

/** Returns the calls that bring the endpoint to config, in order. */
function planOf(
  live: Live,
  addresses: LiveAddress[],
  patch: object,
  params: Params,
): Step[] {
  const settings: Step[] = [];
  const toDualStack =
    live.ResolverEndpointType === "IPV4" &&
    params.ResolverEndpointType === "DUALSTACK";
  // An IPv4 address of a pair can get its IPv6 address with the new type.
  const match = matchAddresses(params.IpAddresses, addresses, toDualStack);
  if (SETTINGS.some((name) => name in patch)) {
    // The live settings can differ from the last config, which can also have
    // left them out. AWS uses Do53 for an endpoint without Protocols.
    const { ResolverEndpointType, Protocols } = params;
    const problem =
      live.ResolverEndpointType &&
      ResolverEndpointType &&
      isRefusedType(live.ResolverEndpointType, ResolverEndpointType)
        ? refusedType
        : Protocols &&
          protocolSwitch(
            live.Protocols?.length ? live.Protocols : ["Do53"],
            Protocols,
          );
    if (problem) throw new Error(problem);
    const UpdateIpAddresses = match.pairs.flatMap(([wanted, { IpId, Ipv6 }]) =>
      toDualStack && wanted.Ipv6 && !Ipv6 ? [{ IpId, Ipv6: wanted.Ipv6 }] : [],
    );
    const sent = Object.fromEntries(
      SETTINGS.flatMap((name) =>
        params[name] === undefined ? [] : [[name, params[name]]],
      ),
    );
    settings.push({
      settings: {
        ...unsetOf(live, patch, params),
        ...sent,
        ...(UpdateIpAddresses.length > 0 && { UpdateIpAddresses }),
      },
    });
  }
  const tags: Step[] = "Tags" in patch ? [{ tagsOf: live.Arn }] : [];
  if (!("IpAddresses" in patch)) return [...settings, ...tags];

  const { missing, extra, broken } = match;
  const inUse = new Set(extra.flatMap(ipsOf));
  const conflict = missing.flatMap(ipsOf).find((ip) => inUse.has(ip));
  if (conflict) {
    throw new Error(
      `The endpoint already uses ${conflict} with another address or subnet. AWS can't change one address of a pair. Move the entry to new addresses and deploy, and then change it again.`,
    );
  }
  const removals = (list: LiveAddress[]): Step[] =>
    list.map(({ IpId }) => ({ remove: IpId }));
  // AWS keeps at least two addresses, so the broken ones can't always go first.
  const spare = addresses.length - broken.length >= 2;
  return [
    ...(spare ? removals(broken) : []),
    ...settings,
    ...missing.map((entry) => ({ add: entry })),
    ...(spare ? [] : removals(broken)),
    ...removals(extra),
    ...tags,
  ];
}

/** The settings that config leaves out, so that the update keeps them. */
const unsetOf = (live: Live, patch: object, params: Params) =>
  unsetSettings<Params>(
    patch,
    params,
    live,
    [...SETTINGS],
    [],
    Object.fromEntries(
      Object.entries(ONLY_FOR).map(([name, directions]) => [
        name,
        ["Direction", directions],
      ]),
    ),
  );

async function sendStep(
  ResolverEndpointId: string,
  step: Step,
  params: Params,
): Promise<void> {
  const resolver = route53ResolverClient();
  if ("tagsOf" in step) return writeTags(NAME, step.tagsOf, params.Tags);
  if ("add" in step) {
    await change(() =>
      resolver.associateResolverEndpointIpAddress({
        ResolverEndpointId,
        IpAddress: step.add,
      }),
    );
  } else if ("remove" in step) {
    await change(() =>
      resolver.disassociateResolverEndpointIpAddress({
        ResolverEndpointId,
        IpAddress: { IpId: step.remove },
      }),
    );
  } else {
    try {
      await resolver.updateResolverEndpoint({
        ResolverEndpointId,
        ...step.settings,
      });
    } catch (error) {
      const unset = Object.fromEntries(
        Object.entries(step.settings).filter(
          ([name]) =>
            name !== "UpdateIpAddresses" &&
            params[name as keyof Params] === undefined,
        ),
      );
      throw mapToStandardError(explainUnsetSettings(error, unset));
    }
  }
}

/** Why the params don't go together, as far as they are known. */
function problemOf(config: Partial<Params>): string | undefined {
  if (isSet(config, "OutpostArn") !== isSet(config, "PreferredInstanceType")) {
    return "Set OutpostArn and PreferredInstanceType together.";
  }
  const Direction = knownValue(config, "Direction");
  if (!Direction) return undefined;
  for (const [name, directions] of Object.entries(ONLY_FOR)) {
    if (isSet(config, name) && !directions.includes(Direction)) {
      return `${name} is only for an endpoint with the Direction ${directions.join(" or ")}.`;
    }
  }
  const Protocols = knownValue(config, "Protocols");
  if (!Array.isArray(Protocols)) return undefined;
  const allowed = {
    INBOUND: ["Do53", "DoH", "DoH-FIPS"],
    OUTBOUND: ["Do53", "DoH"],
    INBOUND_DELEGATION: ["Do53"],
  }[Direction];
  const other = Protocols.find(
    (name) => typeof name === "string" && !allowed.includes(name),
  );
  if (other)
    return `An endpoint with the Direction ${Direction} can't use ${other}.`;
  return Protocols.includes("DoH") && Protocols.includes("DoH-FIPS")
    ? "An endpoint can use DoH or DoH-FIPS, but not both."
    : undefined;
}
