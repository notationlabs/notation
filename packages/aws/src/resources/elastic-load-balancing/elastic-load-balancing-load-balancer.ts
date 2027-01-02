// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  type ResourceOperationContext,
} from "@notation/resource";
import { change, orMissing, removedParam } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { isSet } from "src/resources/utils/config-params";
import { configureNew } from "src/resources/utils/configure-new";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { tagsValue } from "src/resources/tags";
import {
  attributesToSend,
  attributesValue,
  observedAttributes,
  rejectAttributeRemoval,
  type LoadBalancerAttributes,
} from "./attributes";
import { elasticLoadBalancingClient } from "./client";
import {
  changeCertificate,
  createError,
  describeLoadBalancer,
  whileNew,
  type LiveLoadBalancer,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing",
    () =>
      import("@notation/blueprints-aws-elastic-load-balancing/load-balancer"),
  )
).values;
const listenerValues = (
  await optionalPackage(
    "elastic-load-balancing",
    () => import("@notation/blueprints-aws-elastic-load-balancing/listener"),
  )
).values;

const NAME = "ElasticLoadBalancingLoadBalancer";

export type ElasticLoadBalancingLoadBalancerKey = { LoadBalancerName: string };

export type ElasticLoadBalancingLoadBalancerListener = {
  Protocol: (typeof listenerValues)["Protocol"][number];
  LoadBalancerPort: number;
  InstanceProtocol?: (typeof listenerValues)["InstanceProtocol"][number];
  InstancePort: number;
  SSLCertificateId?: string;
};

export type ElasticLoadBalancingHealthCheck = {
  /** Such as `TCP:80` or `HTTP:80/health`. */
  Target: string;
  Interval: number;
  Timeout: number;
  UnhealthyThreshold: number;
  HealthyThreshold: number;
};

export type ElasticLoadBalancingLoadBalancerUpdateParams = {
  /** The listeners that this resource manages, each on its own port. */
  Listeners: ElasticLoadBalancingLoadBalancerListener[];
  /** The IDs of the subnets. Set either this or `AvailabilityZones`. */
  Subnets?: string[];
  /** The zones in the default VPC. Set either this or `Subnets`. */
  AvailabilityZones?: string[];
  SecurityGroups?: string[];
  HealthCheck?: ElasticLoadBalancingHealthCheck;
  /** The attributes to set. Deploy leaves every other one as it is. */
  LoadBalancerAttributes?: LoadBalancerAttributes;
  Tags?: Record<string, string>;
};

export type ElasticLoadBalancingLoadBalancerCreateParams =
  ElasticLoadBalancingLoadBalancerKey &
    ElasticLoadBalancingLoadBalancerUpdateParams & {
      Scheme?: (typeof values)["Scheme"][number];
    };

export type ElasticLoadBalancingLoadBalancerReadResult = {
  DNSName?: string;
  CanonicalHostedZoneNameID?: string;
  VPCId?: string;
};

export type ElasticLoadBalancingLoadBalancerSchema = {
  Key: ElasticLoadBalancingLoadBalancerKey;
  CreateParams: ElasticLoadBalancingLoadBalancerCreateParams;
  UpdateParams: ElasticLoadBalancingLoadBalancerUpdateParams;
  ReadResult: ElasticLoadBalancingLoadBalancerReadResult;
};

const elasticLoadBalancingLoadBalancer =
  resource<ElasticLoadBalancingLoadBalancerSchema>({
    type: "aws/elastic-load-balancing/ElasticLoadBalancingLoadBalancer",
    provider: "@notation/aws/resources/elastic-load-balancing",
    deletes: "listeners, policies and the DNS name",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    // Names, because the EC2 classes need the package of another service.
    blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
  });

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const names = (what: string) =>
  v.pipe(v.array(v.string()), v.minLength(1, `Expected at least one ${what}`));

const KEPT = ["SecurityGroups", "HealthCheck"] as const;

const keptMessage = (param: string) =>
  `Deploy can't reset ${param}. Set the value that you want instead of removing it.`;

/**
 * Untested. Replacement is disabled. A Classic Load Balancer, which costs money
 * while it exists. Deploy refuses a name that is taken.
 *
 * `Listeners` has the ports that this resource manages. Deploy leaves the
 * listeners on other ports as they are, such as those of an
 * `ElasticLoadBalancingListener`.
 *
 * Follows the blueprint `aws/elastic-load-balancing/load-balancer` at version 1.0.0.
 */
export const ElasticLoadBalancingLoadBalancer = elasticLoadBalancingLoadBalancer
  .defineSchema({
    /** Up to 32 letters, digits and hyphens. It is part of the DNS name. */
    LoadBalancerName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!-)[A-Za-z0-9-]{1,32}(?<!-)$/,
          "Expected up to 32 letters, digits and hyphens, without a hyphen at the start or the end",
        ),
      ),
    },
    /** `internet-facing` or `internal`. AWS's default is `internet-facing`. */
    Scheme: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.Scheme),
    },
    Listeners: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(
          v.object({
            /** The protocol of the clients. */
            Protocol: v.picklist(listenerValues.Protocol),
            /** The port that clients connect to. */
            LoadBalancerPort: whole(1, 65535),
            /** The protocol between the load balancer and the servers. */
            InstanceProtocol: v.optional(
              v.picklist(listenerValues.InstanceProtocol),
            ),
            /** The port of the servers. */
            InstancePort: whole(1, 65535),
            /** [HTTPS and SSL] The ARN of a certificate in ACM or IAM. */
            SSLCertificateId: v.optional(v.string()),
          }),
        ),
        v.minLength(1, "Expected at least one listener"),
        v.check(
          (list) =>
            new Set(list.map((entry) => entry.LoadBalancerPort)).size ===
            list.length,
          "Expected each LoadBalancerPort once",
        ),
      ),
    },
    Subnets: {
      propertyType: "param",
      presence: "optional",
      value: names("subnet"),
    },
    AvailabilityZones: {
      propertyType: "param",
      presence: "optional",
      value: names("Availability Zone"),
    },
    SecurityGroups: {
      propertyType: "param",
      presence: "optional",
      value: names("security group"),
    },
    HealthCheck: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.object({
          /** `protocol:port`, with a path for HTTP and HTTPS. */
          Target: v.string(),
          /** The seconds between two checks. */
          Interval: whole(5, 300),
          /** The seconds without an answer after which a check fails. */
          Timeout: whole(2, 60),
          UnhealthyThreshold: whole(2, 10),
          HealthyThreshold: whole(2, 10),
        }),
        v.check(
          ({ Interval, Timeout }) => Timeout < Interval,
          "Expected a Timeout that is less than the Interval",
        ),
      ),
    },
    LoadBalancerAttributes: {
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
    CanonicalHostedZoneNameID: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    VPCId: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { LoadBalancerName, HealthCheck, LoadBalancerAttributes } = params;
      if (!context?.created) await createLoadBalancer(params, context);
      if (!HealthCheck && !LoadBalancerAttributes) return;
      const client = elasticLoadBalancingClient();
      await configureNew(
        `the load balancer ${LoadBalancerName}`,
        context,
        { created: true },
        {
          configure: () =>
            whileNew(context, async () => {
              if (HealthCheck) {
                await client.configureHealthCheck({
                  LoadBalancerName,
                  HealthCheck,
                });
              }
              if (LoadBalancerAttributes) {
                await client.modifyLoadBalancerAttributes({
                  LoadBalancerName,
                  LoadBalancerAttributes,
                });
              }
            }),
          delete: () => client.deleteLoadBalancer({ LoadBalancerName }),
        },
      );
    },

    read: async (key, _context, params) => {
      const live = await describeLoadBalancer(NAME, key.LoadBalancerName);
      const read = {
        ...key,
        Listeners: observedListeners(live, params?.Listeners),
        Subnets: live.Subnets?.length ? live.Subnets : undefined,
        AvailabilityZones: live.AvailabilityZones?.length
          ? live.AvailabilityZones
          : undefined,
        SecurityGroups: live.SecurityGroups?.length
          ? live.SecurityGroups
          : undefined,
        HealthCheck: live.HealthCheck,
        ...(params?.LoadBalancerAttributes && {
          LoadBalancerAttributes: observedAttributes(
            await liveAttributes(key),
            params.LoadBalancerAttributes,
          ),
        }),
        Tags: await readTags(key),
        DNSName: live.DNSName,
        CanonicalHostedZoneNameID: live.CanonicalHostedZoneNameID,
        VPCId: live.VPCId,
      };
      return inConfigOrder(read, params, [
        "Subnets",
        "AvailabilityZones",
        "SecurityGroups",
      ]);
    },

    update: async (key, patch, params, state, context) => {
      const kept = KEPT.find(
        (name) => name in patch && params[name] === undefined,
      );
      if (kept) throw new Error(keptMessage(kept));
      const client = elasticLoadBalancingClient();
      const { LoadBalancerName } = key;
      const live = await describeLoadBalancer(NAME, LoadBalancerName);
      // Refuses a listener before the first change.
      const listeners =
        "Listeners" in patch
          ? listenerChanges(live, params.Listeners, state.Listeners)
          : undefined;

      const { SecurityGroups, HealthCheck } = params;
      if ("SecurityGroups" in patch && SecurityGroups) {
        await change(() =>
          client.applySecurityGroupsToLoadBalancer({
            LoadBalancerName,
            SecurityGroups,
          }),
        );
      }
      if ("Subnets" in patch || "AvailabilityZones" in patch) {
        await setNetwork(key, live, params);
      }
      if ("HealthCheck" in patch && HealthCheck) {
        await change(() =>
          client.configureHealthCheck({ LoadBalancerName, HealthCheck }),
        );
      }
      if ("LoadBalancerAttributes" in patch) {
        await setAttributes(key, params.LoadBalancerAttributes);
      }
      if (listeners) await setListeners(key, listeners, context);
      if ("Tags" in patch) {
        const current = await readTags(key);
        await change(() =>
          replaceTags(current, params.Tags ?? {}, {
            untag: (keys) =>
              client.removeTags({
                LoadBalancerNames: [LoadBalancerName],
                Tags: keys.map((Key) => ({ Key })),
              }),
            tag: (tags) =>
              client.addTags({
                LoadBalancerNames: [LoadBalancerName],
                Tags: tagList(tags, "Key", "Value") ?? [],
              }),
          }),
        );
      }
    },

    // AWS answers in the same way if the load balancer is already gone.
    delete: async ({ LoadBalancerName }) => {
      await change(() =>
        elasticLoadBalancingClient().deleteLoadBalancer({ LoadBalancerName }),
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its listeners and policies, and change its DNS name.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const kept = removedParam(previous, desired, KEPT);
      if (kept) return keptMessage(kept);
      return (
        rejectListenerChange(previous.Listeners, desired.Listeners) ??
        rejectAttributeRemoval(
          previous.LoadBalancerAttributes,
          desired.LoadBalancerAttributes,
        )
      );
    },

    deriveParams: ({ config }) => {
      if (isSet(config, "Subnets") === isSet(config, "AvailabilityZones")) {
        throw new Error("Set either Subnets or AvailabilityZones.");
      }
      return {};
    },
  });

export type ElasticLoadBalancingLoadBalancerInstance = InstanceType<
  typeof ElasticLoadBalancingLoadBalancer
>;

type Key = ElasticLoadBalancingLoadBalancerKey;
type Params = ElasticLoadBalancingLoadBalancerCreateParams;
type Listener = ElasticLoadBalancingLoadBalancerListener;
type LiveListener =
  LiveLoadBalancer["ListenerDescriptions"][number]["Listener"];

async function createLoadBalancer(
  params: Params,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const { LoadBalancerName } = params;
  const taken = `The account already has the Classic Load Balancer ${LoadBalancerName} in this Region, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it, and it costs money until you delete it. If it is yours and carries no traffic, delete it and deploy again. Otherwise, choose another name.`;
  if (await orMissing(describeLoadBalancer(NAME, LoadBalancerName))) {
    throw new Error(taken);
  }
  try {
    await elasticLoadBalancingClient().createLoadBalancer({
      LoadBalancerName,
      Listeners: params.Listeners,
      Subnets: params.Subnets,
      AvailabilityZones: params.AvailabilityZones,
      SecurityGroups: params.SecurityGroups,
      Scheme: params.Scheme,
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    throw createError(error, context, taken);
  }
}

const listenerOn = (
  live: LiveLoadBalancer,
  port: number,
): LiveListener | undefined =>
  live.ListenerDescriptions?.find(
    ({ Listener }) => Listener?.LoadBalancerPort === port,
  )?.Listener;

/** Returns the live listeners on the ports of the config. */
const observedListeners = (
  live: LiveLoadBalancer,
  wanted: Listener[] | undefined,
): Listener[] =>
  (wanted ?? []).flatMap((entry) => {
    const found = listenerOn(live, entry.LoadBalancerPort);
    if (!found) return [];
    return [
      {
        Protocol: found.Protocol as Listener["Protocol"],
        LoadBalancerPort: found.LoadBalancerPort,
        ...(entry.InstanceProtocol !== undefined && {
          InstanceProtocol:
            found.InstanceProtocol as Listener["InstanceProtocol"],
        }),
        InstancePort: found.InstancePort,
        ...((entry.SSLCertificateId ?? found.SSLCertificateId) !==
          undefined && { SSLCertificateId: found.SSLCertificateId }),
      },
    ];
  });

const FIXED = ["Protocol", "InstanceProtocol", "InstancePort"] as const;

/** The setting of a listener that differs and that AWS can't change. */
const fixedDifference = (
  before: Partial<Record<(typeof FIXED)[number], unknown>>,
  after: Listener,
) =>
  FIXED.find(
    (name) =>
      before[name] !== undefined &&
      after[name] !== undefined &&
      !isUnknownAfterApply(after[name]) &&
      before[name] !== after[name],
  );

const fixedMessage = (name: string, port: number) =>
  `AWS can't change ${name} of the listener on port ${port}. To interrupt the traffic on this port and make the listener again, remove it from Listeners, deploy, add the new one and deploy again. Otherwise, use another port.`;

const certificateMessage = (port: number) =>
  `The listener on port ${port} needs its certificate. Set another certificate instead of removing it.`;

const otherCertificateMessage = (port: number) =>
  `Port ${port} already has a listener with another certificate, and Notation can't confirm that this resource manages it. If it is yours, set SSLCertificateId to its current certificate and deploy. You can then change the certificate in another deploy. Otherwise, use another port.`;

function rejectListenerChange(
  previous: Listener[] | undefined,
  desired: Listener[],
): string | undefined {
  if (!Array.isArray(previous) || !Array.isArray(desired)) return undefined;
  for (const after of desired) {
    if (isUnknownAfterApply(after)) continue;
    const port = after.LoadBalancerPort;
    const before = previous.find((entry) => entry.LoadBalancerPort === port);
    if (!before) continue;
    const fixed = fixedDifference(before, after);
    if (fixed) return fixedMessage(fixed, port);
    if (before.SSLCertificateId && after.SSLCertificateId === undefined) {
      return certificateMessage(port);
    }
  }
  return undefined;
}

type ListenerChanges = {
  certificates: [port: number, certificate: string][];
  added: Listener[];
  removed: number[];
};

/**
 * Returns the changes that make the listeners on the ports of the config equal
 * to it. `previous` has the listeners of the last deploy. Only those can be
 * deleted or get another certificate, because others can belong to someone else.
 */
function listenerChanges(
  live: LiveLoadBalancer,
  wanted: Listener[],
  previous: Listener[] = [],
): ListenerChanges {
  const has = (listeners: Listener[], port: number) =>
    listeners.some((entry) => entry.LoadBalancerPort === port);
  const certificates: ListenerChanges["certificates"] = [];
  const added: Listener[] = [];
  for (const entry of wanted) {
    const port = entry.LoadBalancerPort;
    const found = listenerOn(live, port);
    if (!found) {
      added.push(entry);
      continue;
    }
    const fixed = fixedDifference(found, entry);
    if (fixed) throw new Error(fixedMessage(fixed, port));
    const certificate = entry.SSLCertificateId;
    if (certificate === found.SSLCertificateId) continue;
    if (!has(previous, port)) throw new Error(otherCertificateMessage(port));
    if (!certificate) throw new Error(certificateMessage(port));
    certificates.push([port, certificate]);
  }
  const removed = previous
    .map(({ LoadBalancerPort }) => LoadBalancerPort)
    .filter((port) => !has(wanted, port) && listenerOn(live, port));
  return { certificates, added, removed };
}

async function setListeners(
  { LoadBalancerName }: Key,
  { certificates, added, removed }: ListenerChanges,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const client = elasticLoadBalancingClient();
  for (const [LoadBalancerPort, SSLCertificateId] of certificates) {
    await changeCertificate(context, () =>
      client.setLoadBalancerListenerSSLCertificate({
        LoadBalancerName,
        LoadBalancerPort,
        SSLCertificateId,
      }),
    );
  }
  if (added.length > 0) {
    await changeCertificate(context, () =>
      client.createLoadBalancerListeners({
        LoadBalancerName,
        Listeners: added,
      }),
    );
  }
  if (removed.length > 0) {
    await change(() =>
      client.deleteLoadBalancerListeners({
        LoadBalancerName,
        LoadBalancerPorts: removed,
      }),
    );
  }
}

/**
 * Attaches the new subnets or zones before it detaches the old ones, so that
 * the load balancer always has one.
 */
async function setNetwork(
  { LoadBalancerName }: Key,
  live: LiveLoadBalancer,
  params: ElasticLoadBalancingLoadBalancerUpdateParams,
): Promise<void> {
  const client = elasticLoadBalancingClient();
  const missing = (from: string[] = [], wanted: string[] = []) =>
    wanted.filter((entry) => !from.includes(entry));
  if (params.Subnets) {
    const added = missing(live.Subnets, params.Subnets);
    const removed = missing(params.Subnets, live.Subnets);
    if (added.length > 0) {
      try {
        await client.attachLoadBalancerToSubnets({
          LoadBalancerName,
          Subnets: added,
        });
      } catch (error) {
        if (removed.length > 0 && error instanceof Error) {
          error.message += ` A load balancer can have only one subnet in each Availability Zone. To swap a subnet for another in its zone, remove the old one and deploy, then add the new one and deploy again. It needs a subnet in another zone in the meantime.`;
        }
        throw mapToStandardError(error);
      }
    }
    if (removed.length > 0) {
      await change(() =>
        client.detachLoadBalancerFromSubnets({
          LoadBalancerName,
          Subnets: removed,
        }),
      );
    }
    return;
  }
  const added = missing(live.AvailabilityZones, params.AvailabilityZones);
  const removed = missing(params.AvailabilityZones, live.AvailabilityZones);
  if (added.length > 0) {
    await change(() =>
      client.enableAvailabilityZonesForLoadBalancer({
        LoadBalancerName,
        AvailabilityZones: added,
      }),
    );
  }
  if (removed.length > 0) {
    await change(() =>
      client.disableAvailabilityZonesForLoadBalancer({
        LoadBalancerName,
        AvailabilityZones: removed,
      }),
    );
  }
}

async function setAttributes(
  { LoadBalancerName }: Key,
  wanted: LoadBalancerAttributes = {},
): Promise<void> {
  const { request, sentBack } = attributesToSend(
    await liveAttributes({ LoadBalancerName }),
    wanted,
  );
  try {
    await elasticLoadBalancingClient().modifyLoadBalancerAttributes({
      LoadBalancerName,
      LoadBalancerAttributes: request,
    });
  } catch (error) {
    throw explainUnsetSettings(mapToStandardError(error), sentBack);
  }
}

// An error here must not say that the load balancer is missing, because the
// call that describes it has found it.
const liveAttributes = async (key: Key) => {
  const { LoadBalancerAttributes } = await change(() =>
    elasticLoadBalancingClient().describeLoadBalancerAttributes(key),
  );
  return LoadBalancerAttributes;
};

const readTags = async ({ LoadBalancerName }: Key): Promise<Tags> => {
  const { TagDescriptions } = await change(() =>
    elasticLoadBalancingClient().describeTags({
      LoadBalancerNames: [LoadBalancerName],
    }),
  );
  return tagsOfList(TagDescriptions?.[0]?.Tags, "Key", "Value");
};
