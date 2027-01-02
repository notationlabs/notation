// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateClusterV2Input,
  UpdateSecurityInput,
} from "@notation/blueprints-aws-kafka";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { kafkaClient } from "./client";
import {
  checkCluster,
  findCluster,
  messageOf,
  readCluster,
  type LiveCluster,
} from "./shared";

const values = (
  await optionalPackage(
    "kafka",
    () => import("@notation/blueprints-aws-kafka/cluster"),
  )
).values;

const enabled = v.strictObject({ Enabled: v.boolean() });
const inBroker = v.strictObject({ EnabledInBroker: v.boolean() });
const whole = (min: number, max?: number) =>
  v.pipe(
    v.number(),
    v.integer(),
    v.minValue(min),
    v.maxValue(max ?? Number.MAX_SAFE_INTEGER),
  );

const logs = v.strictObject({
  CloudWatchLogs: v.optional(
    v.strictObject({ Enabled: v.boolean(), LogGroup: v.optional(v.string()) }),
  ),
  Firehose: v.optional(
    v.strictObject({
      Enabled: v.boolean(),
      DeliveryStream: v.optional(v.string()),
    }),
  ),
  S3: v.optional(
    v.strictObject({
      Enabled: v.boolean(),
      Bucket: v.optional(v.string()),
      Prefix: v.optional(v.string()),
    }),
  ),
});

const settings = {
  BrokerNodeGroupInfo: v.strictObject({
    /** Such as `kafka.m7g.large`, or `express.m7g.large`. */
    InstanceType: v.pipe(v.string(), v.minLength(5), v.maxLength(64)),
    /** Used only when MSK creates the cluster. */
    ClientSubnets: v.pipe(v.array(v.string()), v.minLength(1)),
    /** Used only when MSK creates the cluster. */
    SecurityGroups: v.optional(v.array(v.string())),
    /** Used only when MSK creates the cluster. */
    BrokerAZDistribution: v.optional(
      v.picklist(values["BrokerNodeGroupInfo.BrokerAZDistribution"]),
    ),
    StorageInfo: v.optional(
      v.strictObject({
        EbsStorageInfo: v.strictObject({
          /** In GiB. It can only grow. */
          VolumeSize: whole(1, 16_384),
          ProvisionedThroughput: v.optional(
            v.strictObject({
              Enabled: v.boolean(),
              VolumeThroughput: v.optional(whole(1)),
            }),
          ),
        }),
      }),
    ),
  }),
  // Every way to sign in is set by name, so that deploy sees each one that
  // someone else turns on.
  ClientAuthentication: v.strictObject({
    Sasl: v.strictObject({ Iam: enabled, Scram: enabled }),
    Tls: v.pipe(
      v.strictObject({
        Enabled: v.boolean(),
        CertificateAuthorityArnList: v.optional(v.array(v.string())),
      }),
      v.check(
        (tls) => !tls.Enabled || Boolean(tls.CertificateAuthorityArnList),
        "Expected a CertificateAuthorityArnList, because Enabled is true",
      ),
    ),
    Unauthenticated: enabled,
  }),
  EncryptionInfo: v.strictObject({
    EncryptionInTransit: v.strictObject({
      ClientBroker: v.picklist(
        values["EncryptionInfo.EncryptionInTransit.ClientBroker"],
      ),
      /** Used only when MSK creates the cluster. */
      InCluster: v.optional(v.boolean()),
    }),
    /** Used only when MSK creates the cluster. */
    EncryptionAtRest: v.optional(
      v.strictObject({ DataVolumeKMSKeyId: v.string() }),
    ),
  }),
  ConfigurationInfo: v.strictObject({ Arn: v.string(), Revision: whole(1) }),
  ConnectivityInfo: v.strictObject({
    PublicAccess: v.strictObject({ Type: v.string() }),
    VpcConnectivity: v.optional(
      v.strictObject({
        ClientAuthentication: v.strictObject({
          Sasl: v.strictObject({ Iam: enabled, Scram: enabled }),
          Tls: enabled,
        }),
      }),
    ),
    NetworkType: v.optional(
      v.picklist(values["BrokerNodeGroupInfo.ConnectivityInfo.NetworkType"]),
    ),
  }),
  OpenMonitoring: v.strictObject({
    Prometheus: v.strictObject({
      JmxExporter: v.optional(inBroker),
      NodeExporter: v.optional(inBroker),
    }),
  }),
  LoggingInfo: v.strictObject({
    BrokerLogs: logs,
    AuthorizerLogs: v.optional(logs),
  }),
  Rebalancing: v.strictObject({
    Status: v.picklist(values["Rebalancing.Status"]),
  }),
  Serverless: v.strictObject({
    VpcConfigs: v.pipe(
      v.array(
        v.strictObject({
          SubnetIds: v.pipe(v.array(v.string()), v.minLength(1)),
          SecurityGroupIds: v.optional(v.array(v.string())),
        }),
      ),
      v.minLength(1),
      v.maxLength(5),
    ),
    ClientAuthentication: v.strictObject({
      Sasl: v.strictObject({ Iam: enabled }),
    }),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type KafkaClusterKey = { ClusterArn: string };

export type KafkaClusterUpdateParams = {
  BrokerNodeGroupInfo?: Setting<"BrokerNodeGroupInfo">;
  NumberOfBrokerNodes?: number;
  KafkaVersion?: string;
  ClientAuthentication?: Setting<"ClientAuthentication">;
  EncryptionInfo?: Setting<"EncryptionInfo">;
  ConfigurationInfo?: Setting<"ConfigurationInfo">;
  ConnectivityInfo?: Setting<"ConnectivityInfo">;
  EnhancedMonitoring?: (typeof values.EnhancedMonitoring)[number];
  OpenMonitoring?: Setting<"OpenMonitoring">;
  LoggingInfo?: Setting<"LoggingInfo">;
  StorageMode?: (typeof values.StorageMode)[number];
  Rebalancing?: Setting<"Rebalancing">;
  Tags?: Tags;
};

export type KafkaClusterCreateParams = KafkaClusterUpdateParams & {
  ClusterName: string;
  Serverless?: Setting<"Serverless">;
};

export type KafkaClusterSchema = {
  Key: KafkaClusterKey;
  CreateParams: KafkaClusterCreateParams;
  UpdateParams: KafkaClusterUpdateParams;
  ReadResult: {
    ZookeeperConnectString?: string;
    ZookeeperConnectStringTls?: string;
  };
};

const kafkaCluster = resource<KafkaClusterSchema>({
  type: "aws/kafka/KafkaCluster",
  provider: "@notation/aws/resources/kafka",
  deletes: "messages and topics",
  // The network interfaces of the brokers use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const fixedParam = (name: string) => () =>
  `MSK uses ${name} only when it creates the cluster, and a new cluster would lose the messages in this one. Set ${name} back, or declare another cluster with its own ID and name.`;

/** What a cluster has when config says nothing about its connectivity. */
const PRIVATE = { PublicAccess: { Type: "DISABLED" } };

const optionalSetting = <Name extends keyof typeof settings>(name: Name) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: settings[name],
  }) as const;

const kafkaClusterSchema = kafkaCluster.defineSchema({
  ClusterArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ClusterName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    rejectReplace: fixedParam("ClusterName"),
  },
  /** Makes a serverless cluster. It takes only this, the name and the tags. */
  Serverless: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: settings.Serverless,
    rejectReplace: fixedParam("Serverless"),
  },
  /** The brokers, their network and their disks. */
  BrokerNodeGroupInfo: optionalSetting("BrokerNodeGroupInfo"),
  /** A multiple of the number of Availability Zones. Deploy only adds brokers. */
  NumberOfBrokerNodes: {
    propertyType: "param",
    presence: "optional",
    value: whole(1),
  },
  /**
   * The version of Apache Kafka. Deploy never goes back to an earlier one, and
   * ignores a newer version than this.
   */
  KafkaVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(128),
      v.regex(/^\d+\.\d+/, 'Expected a version such as "3.9.x"'),
    ),
  },
  /** How clients sign in. Set each way to true or false. */
  ClientAuthentication: optionalSetting("ClientAuthentication"),
  EncryptionInfo: optionalSetting("EncryptionInfo"),
  /** The MSK configuration of the brokers. */
  ConfigurationInfo: optionalSetting("ConfigurationInfo"),
  /**
   * Access from the internet and from other VPCs. MSK can turn these on only
   * after it has created the cluster.
   *
   * Default: no access from the internet.
   */
  ConnectivityInfo: {
    propertyType: "param",
    presence: "optional",
    value: settings.ConnectivityInfo,
    default: PRIVATE,
  },
  EnhancedMonitoring: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.EnhancedMonitoring),
  },
  OpenMonitoring: optionalSetting("OpenMonitoring"),
  LoggingInfo: optionalSetting("LoggingInfo"),
  /** Deploy can turn on tiered storage, but not turn it off. */
  StorageMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.StorageMode),
  },
  /** Intelligent rebalancing, for Express brokers. */
  Rebalancing: optionalSetting("Rebalancing"),
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  ZookeeperConnectString: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  ZookeeperConnectStringTls: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const OBSERVED = [
  "BrokerNodeGroupInfo",
  "NumberOfBrokerNodes",
  "KafkaVersion",
  "ClientAuthentication",
  "EncryptionInfo",
  "ConfigurationInfo",
  "ConnectivityInfo",
  "EnhancedMonitoring",
  "OpenMonitoring",
  "LoggingInfo",
  "StorageMode",
  "Rebalancing",
] as const;

/**
 * An Amazon MSK cluster, with brokers that you choose or serverless. Create
 * fails when a cluster has the name, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/kafka/cluster` at version 1.0.0.
 */
export const KafkaCluster = kafkaClusterSchema.defineOperations({
  create: async (params) => {
    const mistake = wrongKind(params) ?? onlyLater(params);
    if (mistake) {
      throw new Error(
        `Can't create the cluster ${params.ClusterName}. ${mistake}`,
      );
    }
    const kafka = kafkaClient();
    let ClusterArn: string | undefined;
    try {
      ({ ClusterArn } = await kafka.createClusterV2(createRequest(params)));
    } catch (error) {
      const known = matchError(error, kafka.createClusterV2);
      if (known?.code === "ConflictException") {
        throw new Error(
          `MSK refused to create the cluster ${params.ClusterName}: ${messageOf(error)} Notation doesn't take over a cluster that has the name. Choose another name, or delete the cluster if it is yours and you don't need its data.`,
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
    if (!ClusterArn) {
      throw new Error(
        `MSK returned no ARN for the cluster ${params.ClusterName}. Check the MSK console before you deploy again.`,
      );
    }
    return { ClusterArn };
  },

  // The params that can't change are left out. A cluster that heals or is
  // maintained still serves its clients, so the read doesn't wait for it.
  read: async ({ ClusterArn }, context, params) => {
    const live = await readCluster(ClusterArn);
    checkCluster(live, ["CREATING", "UPDATING", "DELETING"], context);
    return {
      ClusterArn,
      ...observedParams(live, params),
      ZookeeperConnectString: live.Provisioned?.ZookeeperConnectString,
      ZookeeperConnectStringTls: live.Provisioned?.ZookeeperConnectStringTls,
      Tags: tagsOfMap(live.Tags),
    };
  },

  update: async ({ ClusterArn }, patch, params, state, context) =>
    keepContext(context, async () => {
      // A cluster is active again after a failed operation, so only the
      // operation itself says whether it worked.
      if (typeof context?.operation === "string") {
        await checkOperation(context.operation, context);
      }
      const live = await readCluster(ClusterArn);
      const made = (context?.made ?? []) as string[];
      if (made.length === 0) {
        const unsafe =
          wrongKind(params) ?? unsafeChange(live, patch, params, state);
        if (unsafe) {
          throw new Error(
            `Can't update the cluster ${live.ClusterName}. ${unsafe}`,
          );
        }
      }
      const next = updates(live, patch, params).find(
        ([name]) => !made.includes(name),
      );
      if (next || made.length > 0) {
        checkCluster(live, NOT_ACTIVE, context);
      }
      if (next) {
        const [name, send] = next;
        let operation: string;
        try {
          operation = (await send()).ClusterOperationArn;
        } catch (error) {
          throw mapToStandardError(error);
        }
        // MSK makes one update at a time.
        throw waitingLong(
          `MSK to update ${name} of the cluster ${live.ClusterName}`,
          context,
          { made: [...made, name], operation },
        );
      }
      if (!("Tags" in patch)) return;
      const kafka = kafkaClient();
      try {
        await replaceTags(tagsOfMap(live.Tags), params.Tags ?? {}, {
          untag: (TagKeys) =>
            kafka.untagResource({ ResourceArn: ClusterArn, TagKeys }),
          tag: (Tags) => kafka.tagResource({ ResourceArn: ClusterArn, Tags }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }),

  delete: async ({ ClusterArn }, _state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(ClusterArn);
      if (!live) return;
      const waits = Number(context?.waits ?? 0);
      if (live.State === "DELETING" || context?.deletedAt !== undefined) {
        const deletedAt = Number(context?.deletedAt ?? waits);
        if (live.State !== "DELETING" && waits - deletedAt > STALE_READS) {
          throw new Error(
            `MSK accepted the delete of the cluster ${live.ClusterName}, but the cluster has the state ${live.State}. Check it in the MSK console before you try again.`,
          );
        }
        throw waitingLong(
          `MSK to delete the cluster ${live.ClusterName}`,
          context,
          { deletedAt },
        );
      }
      if (live.State === "CREATING" || live.State === "UPDATING") {
        throw waitingLong(
          `the cluster ${live.ClusterName}, which is ${live.State}`,
          context,
        );
      }
      const kafka = kafkaClient();
      try {
        await kafka.deleteCluster({ ClusterArn });
      } catch (error) {
        const known = matchError(error, kafka.deleteCluster);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
      throw waitingLong(
        `MSK to delete the cluster ${live.ClusterName}`,
        context,
        {
          deletedAt: waits,
        },
      );
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this KafkaCluster would delete its topics and their messages.";
    }
    if (!desired) return undefined;
    for (const path of FIXED_MEMBERS) {
      const before = memberAt(previous, path);
      const after = memberAt(desired, path);
      if (after === UNKNOWN || before === UNKNOWN) continue;
      if (!sameMembers(before, after)) return fixedParam(path.join("."))();
    }
    for (const name of OBSERVED) {
      const after =
        name === "ConnectivityInfo" && desired[name] === undefined
          ? PRIVATE
          : desired[name];
      const removed = removedMember(previous[name], after, name);
      if (removed) {
        return `MSK might keep ${removed} when your code leaves it out. Set ${removed} to the value that you want instead of removing it.`;
      }
    }
    return undefined;
  },
});

export type KafkaClusterInstance = InstanceType<typeof KafkaCluster>;

type Params = KafkaClusterCreateParams;
type Context = ResourceOperationContext | undefined;
type Send = () => Promise<{ ClusterOperationArn: string }>;

/** The members that only a create can send, of params that can change. */
const FIXED_MEMBERS = [
  ["BrokerNodeGroupInfo", "ClientSubnets"],
  ["BrokerNodeGroupInfo", "SecurityGroups"],
  ["BrokerNodeGroupInfo", "BrokerAZDistribution"],
  ["EncryptionInfo", "EncryptionInTransit", "InCluster"],
  ["EncryptionInfo", "EncryptionAtRest"],
] as const;

/** The states in which MSK accepts no update. */
const NOT_ACTIVE = [
  "CREATING",
  "UPDATING",
  "DELETING",
  "HEALING",
  "MAINTENANCE",
  "REBOOTING_BROKER",
];

/** How often a cluster can look unchanged after the call that deletes it. */
const STALE_READS = 3;

const UNKNOWN = Symbol("unknown");

/** Follows the path, or returns UNKNOWN if deploy doesn't know the value yet. */
function memberAt(value: unknown, path: readonly string[]): unknown {
  for (const name of path) {
    if (isUnknownAfterApply(value)) return UNKNOWN;
    value = (value as Record<string, unknown> | undefined)?.[name];
  }
  return isUnknownAfterApply(value) ||
    (Array.isArray(value) && value.some((entry) => isUnknownAfterApply(entry)))
    ? UNKNOWN
    : value;
}

/** Compares two values. The order of subnets and groups has no meaning. */
const sameMembers = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b)
    ? sameValue([...a].sort(), [...b].sort())
    : sameValue(a, b);

/** Why the params don't fit the kind of the cluster. */
function wrongKind(params: Params): string | undefined {
  if (params.Serverless) {
    const extra = OBSERVED.filter((name) => params[name] !== undefined);
    return extra.length > 0
      ? `A serverless cluster has no ${extra.join(", ")}. Remove them, or remove Serverless.`
      : undefined;
  }
  const missing = (
    [
      "BrokerNodeGroupInfo",
      "NumberOfBrokerNodes",
      "KafkaVersion",
      "ClientAuthentication",
      "EncryptionInfo",
    ] as const
  ).filter((name) => params[name] === undefined);
  return missing.length > 0
    ? `Set ${missing.join(", ")}, or set Serverless for a serverless cluster.`
    : undefined;
}

/** Why a create can't send the connectivity. */
function onlyLater({ ConnectivityInfo }: Params): string | undefined {
  if (!ConnectivityInfo) return undefined;
  const { PublicAccess, VpcConnectivity, NetworkType } = ConnectivityInfo;
  const vpc = VpcConnectivity?.ClientAuthentication;
  const later = [
    PublicAccess.Type !== "DISABLED" && "PublicAccess",
    (vpc?.Sasl.Iam.Enabled || vpc?.Sasl.Scram.Enabled || vpc?.Tls.Enabled) &&
      "VpcConnectivity",
    NetworkType === "DUAL" && "NetworkType",
  ].filter(Boolean);
  return later.length > 0
    ? `MSK can turn on ${later.join(", ")} only after it has created the cluster. Deploy the cluster without ConnectivityInfo first, then add it and deploy again.`
    : undefined;
}

function createRequest(params: Params): CreateClusterV2Input {
  const { ClusterName, Serverless, Tags } = params;
  const request = Serverless
    ? { ClusterName, Serverless, Tags: tagMap(Tags) }
    : {
        ClusterName,
        Tags: tagMap(Tags),
        // `onlyLater` has checked that the connectivity is what MSK starts with.
        Provisioned: {
          BrokerNodeGroupInfo: params.BrokerNodeGroupInfo,
          NumberOfBrokerNodes: params.NumberOfBrokerNodes,
          KafkaVersion: params.KafkaVersion,
          ClientAuthentication: params.ClientAuthentication,
          EncryptionInfo: params.EncryptionInfo,
          ConfigurationInfo: params.ConfigurationInfo,
          EnhancedMonitoring: params.EnhancedMonitoring,
          OpenMonitoring: params.OpenMonitoring,
          LoggingInfo: params.LoggingInfo,
          StorageMode: params.StorageMode,
          Rebalancing: params.Rebalancing,
        },
      };
  // The client's type requires `Provisioned` for a serverless cluster too.
  return request as CreateClusterV2Input;
}

/**
 * Returns the live settings by the names of the params. The members that only
 * a create can set have the value of config.
 */
function settingsOf(
  { Provisioned: live }: LiveCluster,
  params: Params | undefined,
): Partial<Params> {
  if (!live) return {};
  const group = live.BrokerNodeGroupInfo;
  const ebs = group?.StorageInfo?.EbsStorageInfo;
  const sent = params?.BrokerNodeGroupInfo;
  const wantedSize = sent?.StorageInfo?.EbsStorageInfo.VolumeSize;
  const software = live.CurrentBrokerSoftwareInfo;
  return {
    BrokerNodeGroupInfo: {
      ...sent,
      InstanceType: group?.InstanceType,
      StorageInfo: ebs && {
        EbsStorageInfo: {
          ...ebs,
          // MSK can grow the disks by itself, and can't make them smaller.
          VolumeSize:
            wantedSize !== undefined && Number(ebs.VolumeSize) >= wantedSize
              ? wantedSize
              : ebs.VolumeSize,
        },
      },
    },
    NumberOfBrokerNodes: live.NumberOfBrokerNodes,
    KafkaVersion: observedVersion(params?.KafkaVersion, software?.KafkaVersion),
    ClientAuthentication: live.ClientAuthentication,
    EncryptionInfo: {
      ...params?.EncryptionInfo,
      EncryptionInTransit: {
        ...params?.EncryptionInfo?.EncryptionInTransit,
        ClientBroker: live.EncryptionInfo?.EncryptionInTransit?.ClientBroker,
      },
    },
    ConfigurationInfo: software?.ConfigurationArn
      ? {
          Arn: software.ConfigurationArn,
          Revision: software.ConfigurationRevision,
        }
      : undefined,
    ConnectivityInfo: {
      ...group?.ConnectivityInfo,
      PublicAccess: group?.ConnectivityInfo?.PublicAccess?.Type
        ? group.ConnectivityInfo.PublicAccess
        : PRIVATE.PublicAccess,
    },
    EnhancedMonitoring: live.EnhancedMonitoring,
    OpenMonitoring: live.OpenMonitoring,
    LoggingInfo: live.LoggingInfo,
    StorageMode: live.StorageMode,
    Rebalancing: live.Rebalancing,
  } as Partial<Params>;
}

/** The live values of what config sets, and of the access from the internet. */
function observedParams(live: LiveCluster, params: Params | undefined) {
  if (!live.Provisioned) return {};
  const wanted = {
    ...params,
    ConnectivityInfo: params?.ConnectivityInfo ?? PRIVATE,
  } as Partial<Params>;
  return observedSettings<Partial<Params>>(
    OBSERVED,
    settingsOf(live, params),
    wanted,
  );
}

/**
 * Compares the numbers of two versions, such as `3.6.0` and `3.9.x.kraft`. An
 * `x` matches any number.
 */
function compareVersions(a: string, b: string): number {
  const other = b.split(".");
  for (const [i, part] of a.split(".").slice(0, 3).entries()) {
    const difference = Number(part) - Number(other[i]);
    if (Number.isNaN(difference)) return 0;
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Returns the version of config if the live one is the same or newer. */
const observedVersion = (
  wanted: string | undefined,
  live: string | undefined,
) =>
  wanted !== undefined &&
  live !== undefined &&
  compareVersions(live, wanted) > 0
    ? wanted
    : live;

/**
 * Returns the updates to make, in order. An update also sends the live values
 * of the other settings that it takes, because AWS doesn't say whether MSK
 * keeps what an update leaves out.
 */
function updates(
  live: LiveCluster,
  patch: object,
  params: Params,
): [name: string, send: Send][] {
  if (!live.Provisioned) return [];
  const kafka = kafkaClient();
  const target = () => {
    if (!live.CurrentVersion) {
      throw new Error(
        `MSK returned no CurrentVersion for the cluster ${live.ClusterName}, which an update needs.`,
      );
    }
    return {
      ClusterArn: live.ClusterArn,
      CurrentVersion: live.CurrentVersion,
    };
  };
  const wanted = {
    ...params,
    ConnectivityInfo: params.ConnectivityInfo ?? PRIVATE,
  } as Params;
  const current = settingsOf(live, params) as Params;
  const observed = observedParams(live, params);
  const changes = (name: (typeof OBSERVED)[number]) =>
    name in patch &&
    wanted[name] !== undefined &&
    !sameValue(wanted[name], observed[name]);
  const merged = <Name extends (typeof OBSERVED)[number]>(...names: Name[]) =>
    settingsToSend<Params>(names, current, {}, wanted) as Pick<Params, Name>;

  const list: [string, Send][] = [];
  const connectivity: [string, Send] = [
    "ConnectivityInfo",
    () =>
      kafka.updateConnectivity({ ...target(), ...merged("ConnectivityInfo") }),
  ];
  const connects = changes("ConnectivityInfo");
  // Access from the internet needs the sign-in first, and is closed before
  // the sign-in becomes weaker.
  const closes = wanted.ConnectivityInfo?.PublicAccess.Type === "DISABLED";
  if (connects && closes) list.push(connectivity);
  if (changes("ClientAuthentication") || changes("EncryptionInfo")) {
    const ClientBroker = wanted.EncryptionInfo?.EncryptionInTransit
      .ClientBroker as string;
    list.push([
      "the security",
      () =>
        kafka.updateSecurity({
          ...target(),
          ClientAuthentication: wanted.ClientAuthentication,
          EncryptionInfo: { EncryptionInTransit: { ClientBroker } },
        } as UpdateSecurityInput),
    ]);
  }
  if (connects && !closes) list.push(connectivity);

  if (changes("KafkaVersion")) {
    list.push([
      "KafkaVersion",
      () =>
        kafka.updateClusterKafkaVersion({
          ...target(),
          TargetKafkaVersion: wanted.KafkaVersion!,
          ...merged("ConfigurationInfo"),
        }),
    ]);
  } else if (changes("ConfigurationInfo")) {
    list.push([
      "ConfigurationInfo",
      () =>
        kafka.updateClusterConfiguration({
          ...target(),
          ConfigurationInfo: wanted.ConfigurationInfo!,
        }),
    ]);
  }
  if (
    changes("EnhancedMonitoring") ||
    changes("OpenMonitoring") ||
    changes("LoggingInfo")
  ) {
    list.push([
      "the monitoring and logs",
      () =>
        kafka.updateMonitoring({
          ...target(),
          ...merged("EnhancedMonitoring", "OpenMonitoring", "LoggingInfo"),
        }),
    ]);
  }
  if (changes("Rebalancing")) {
    list.push([
      "Rebalancing",
      () =>
        kafka.updateRebalancing({
          ...target(),
          Rebalancing: wanted.Rebalancing!,
        }),
    ]);
  }
  const { InstanceType, StorageInfo } = wanted.BrokerNodeGroupInfo ?? {};
  const group = observed.BrokerNodeGroupInfo;
  if (
    changes("BrokerNodeGroupInfo") &&
    InstanceType !== group?.InstanceType &&
    InstanceType !== undefined
  ) {
    list.push([
      "InstanceType",
      () =>
        kafka.updateBrokerType({
          ...target(),
          TargetInstanceType: InstanceType,
        }),
    ]);
  }
  if (changes("StorageMode")) {
    list.push([
      "StorageMode",
      () =>
        kafka.updateStorage({
          ...target(),
          StorageMode: wanted.StorageMode,
        }),
    ]);
  }
  if (
    changes("BrokerNodeGroupInfo") &&
    StorageInfo !== undefined &&
    !sameValue(StorageInfo, group?.StorageInfo)
  ) {
    const ebs =
      live.Provisioned.BrokerNodeGroupInfo.StorageInfo?.EbsStorageInfo;
    const { VolumeSize, ProvisionedThroughput } = StorageInfo.EbsStorageInfo;
    list.push([
      "the storage",
      () =>
        kafka.updateBrokerStorage({
          ...target(),
          TargetBrokerEBSVolumeInfo: [
            {
              // The only value that MSK accepts.
              KafkaBrokerNodeId: "ALL",
              VolumeSizeGB: Math.max(VolumeSize, ebs?.VolumeSize ?? 0),
              ProvisionedThroughput:
                ProvisionedThroughput ?? ebs?.ProvisionedThroughput,
            },
          ],
        }),
    ]);
  }
  if (changes("NumberOfBrokerNodes")) {
    list.push([
      "NumberOfBrokerNodes",
      () =>
        kafka.updateBrokerCount({
          ...target(),
          TargetNumberOfBrokerNodes: wanted.NumberOfBrokerNodes!,
        }),
    ]);
  }
  return list;
}

/**
 * Why deploy doesn't make a change. This compares with the live cluster, so
 * that deploy accepts a change that someone made in MSK before.
 */
function unsafeChange(
  { Provisioned: live }: LiveCluster,
  patch: object,
  params: Params,
  recorded: Partial<Params>,
): string | undefined {
  if (!live) return undefined;
  const version = live.CurrentBrokerSoftwareInfo?.KafkaVersion;
  const { KafkaVersion, NumberOfBrokerNodes } = params;
  if (
    "KafkaVersion" in patch &&
    KafkaVersion &&
    version &&
    compareVersions(KafkaVersion, version) < 0 &&
    (!recorded.KafkaVersion ||
      compareVersions(KafkaVersion, recorded.KafkaVersion) < 0)
  ) {
    return `It runs Kafka ${version}, and MSK can't go back to ${KafkaVersion}. Set KafkaVersion to "${version}".`;
  }
  if (
    "NumberOfBrokerNodes" in patch &&
    NumberOfBrokerNodes !== undefined &&
    NumberOfBrokerNodes < live.NumberOfBrokerNodes
  ) {
    return `It has ${live.NumberOfBrokerNodes} brokers, and deploy doesn't remove any, because a broker can hold messages. Move the partitions and remove the brokers in MSK first, or set NumberOfBrokerNodes to ${live.NumberOfBrokerNodes}.`;
  }
  if (
    "StorageMode" in patch &&
    live.StorageMode === "TIERED" &&
    params.StorageMode === "LOCAL"
  ) {
    return 'Deploy doesn\'t turn off tiered storage, because that can lose the messages in it. Set StorageMode to "TIERED".';
  }
  if (
    "ConnectivityInfo" in patch &&
    live.BrokerNodeGroupInfo?.ConnectivityInfo?.NetworkType === "DUAL" &&
    params.ConnectivityInfo?.NetworkType === "IPV4"
  ) {
    return 'MSK can\'t change NetworkType from DUAL back to IPV4. Set it to "DUAL".';
  }
  const group = params.BrokerNodeGroupInfo;
  if (!("BrokerNodeGroupInfo" in patch) || !group) return undefined;
  const type = live.BrokerNodeGroupInfo?.InstanceType;
  const familyOf = (name: string) => name.split(".")[0];
  if (type && familyOf(type) !== familyOf(group.InstanceType)) {
    return `Deploy doesn't change the brokers from ${type} to ${group.InstanceType}, because MSK has to move every partition for that. Upgrade the cluster in MSK, then set InstanceType.`;
  }
  const size =
    live.BrokerNodeGroupInfo?.StorageInfo?.EbsStorageInfo?.VolumeSize;
  const wantedSize = group.StorageInfo?.EbsStorageInfo.VolumeSize;
  const recordedSize =
    recorded.BrokerNodeGroupInfo?.StorageInfo?.EbsStorageInfo.VolumeSize;
  if (
    size !== undefined &&
    wantedSize !== undefined &&
    wantedSize < size &&
    (recordedSize === undefined || wantedSize < recordedSize)
  ) {
    return `Its disks have ${size} GiB, and MSK can't make them smaller. Set VolumeSize to ${size}.`;
  }
  return undefined;
}

/** Waits for an operation, and throws the error of MSK if it failed. */
async function checkOperation(
  ClusterOperationArn: string,
  context: Context,
): Promise<void> {
  const kafka = kafkaClient();
  let info;
  try {
    info = (await kafka.describeClusterOperationV2({ ClusterOperationArn }))
      .ClusterOperationInfo;
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, kafka.describeClusterOperationV2),
    });
  }
  if (info.OperationState === "UPDATE_COMPLETE") return;
  // The blueprint lists no states of a failure. MSK gives them an error.
  const { ErrorCode, ErrorString } = info.ErrorInfo ?? {};
  if (ErrorCode || ErrorString || info.OperationState?.endsWith("_FAILED")) {
    throw new Error(
      `MSK reports ${info.OperationState} for the operation ${info.OperationType}. ${[ErrorCode, ErrorString].filter(Boolean).join(": ")} Fix the cause, then deploy again.`,
    );
  }
  throw waitingLong(`MSK to finish ${info.OperationType}`, context);
}
