// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  CreateInstancesFromSnapshotInput,
  GetInstanceOutput,
} from "@notation/blueprints-aws-lightsail";
import { tagsValue } from "src/resources/tags";
import { removedParam } from "src/resources/utils/calls";
import { refusePlainSecret } from "src/resources/utils/config-params";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { observedSettings } from "src/resources/utils/settings";
import type { Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { lightsailClient } from "./client";
import {
  addOnChanges,
  createNamed,
  deleteNamed,
  findInstance,
  instanceAddOnsValue,
  liveTags,
  makeChanges,
  nameValue,
  observedAddOns,
  optional,
  output,
  required,
  restoreDateValue,
  restoreProblem,
  tagChanges,
  tagRequest,
  text,
  type AddOn,
  type Change,
  type Context,
} from "./shared";

export type LightsailInstanceKey = { InstanceName: string };

type MetadataOptions = {
  HttpTokens?: "optional" | "required";
  HttpEndpoint?: "disabled" | "enabled";
  HttpPutResponseHopLimit?: number;
  HttpProtocolIpv6?: "disabled" | "enabled";
};

type Settings = MetadataOptions & {
  BundleId: string;
  IpAddressType?: "dualstack" | "ipv4" | "ipv6";
};

export type LightsailInstanceUpdateParams = Settings & {
  UserData?: string;
  AddOns?: AddOn[];
  Tags?: Tags;
};

export type LightsailInstanceCreateParams = LightsailInstanceKey &
  LightsailInstanceUpdateParams & {
    AvailabilityZone: string;
    BlueprintId?: string;
    InstanceSnapshotName?: string;
    SourceInstanceName?: string;
    RestoreDate?: string;
    UseLatestRestorableAutoSnapshot?: true;
    KeyPairName?: string;
  };

export type LightsailInstanceReadResult = {
  Arn?: string;
  PublicIpAddress?: string;
  PrivateIpAddress?: string;
  Ipv6Addresses?: string[];
  Username?: string;
};

export type LightsailInstanceSchema = {
  Key: LightsailInstanceKey;
  CreateParams: LightsailInstanceCreateParams;
  UpdateParams: LightsailInstanceUpdateParams;
  ReadResult: LightsailInstanceReadResult;
};

const NAME = "LightsailInstance";

const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `Lightsail uses ${name} only when it creates the instance, and a new instance would lose the files of this one. Set ${name} back, or declare another instance with its own ID and name, move the files and the traffic to it, and then remove this one.`,
  }) as const;

const lightsailInstanceSchema = resource<LightsailInstanceSchema>({
  type: "aws/lightsail/LightsailInstance",
  provider: "@notation/aws/resources/lightsail",
  deletes: "files on its system disk and its automatic snapshots",
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
}).defineSchema({
  InstanceName: {
    ...required,
    ...fixed("InstanceName"),
    primaryKey: true,
    value: nameValue,
  },
  /** Such as `eu-west-1a`. */
  AvailabilityZone: {
    ...required,
    ...fixed("AvailabilityZone"),
    value: text,
  },
  /**
   * The operating system or app of a new instance, such as `ubuntu_24_04`. Set
   * either this or a snapshot.
   */
  BlueprintId: { ...optional, ...fixed("BlueprintId"), value: text },
  /**
   * The size and price, such as `small_3_0`. Deploy can't change it. After a
   * change in Lightsail, set it to the new one.
   */
  BundleId: { ...required, value: text },
  /** The manual snapshot that the new instance is a copy of. */
  InstanceSnapshotName: {
    ...optional,
    ...fixed("InstanceSnapshotName"),
    value: nameValue,
  },
  /** The instance whose automatic snapshot the new one is a copy of. */
  SourceInstanceName: {
    ...optional,
    ...fixed("SourceInstanceName"),
    value: nameValue,
  },
  RestoreDate: {
    ...optional,
    ...fixed("RestoreDate"),
    value: restoreDateValue,
  },
  UseLatestRestorableAutoSnapshot: {
    ...optional,
    ...fixed("UseLatestRestorableAutoSnapshot"),
    value: v.literal(true),
  },
  /** The key pair for SSH. */
  KeyPairName: { ...optional, ...fixed("KeyPairName"), value: nameValue },
  /**
   * The script that the instance runs when it first starts. It must be a
   * credential, because a script can contain a secret. Used only when deploy
   * creates the instance, so a later change has no effect.
   */
  UserData: { ...optional, sensitive: true, value: text },
  /** Deploy can't change an instance to or from `ipv6`. */
  IpAddressType: {
    ...optional,
    value: v.picklist(["dualstack", "ipv4", "ipv6"]),
  },
  /** `required` protects the metadata of the instance against request forgery. */
  HttpTokens: { ...optional, value: v.picklist(["optional", "required"]) },
  HttpEndpoint: { ...optional, value: v.picklist(["disabled", "enabled"]) },
  HttpPutResponseHopLimit: {
    ...optional,
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  HttpProtocolIpv6: {
    ...optional,
    value: v.picklist(["disabled", "enabled"]),
  },
  /** Without it, deploy leaves the add-ons as they are. */
  AddOns: { ...optional, value: instanceAddOnsValue },
  Tags: { ...optional, default: {}, value: tagsValue },
  Arn: output,
  /** Without a static IP, it changes when the instance stops and starts. */
  PublicIpAddress: output,
  PrivateIpAddress: output,
  Ipv6Addresses: { ...output, value: v.array(v.string()) },
  /** The user name for SSH. */
  Username: output,
} as const);

const METADATA = [
  "HttpTokens",
  "HttpEndpoint",
  "HttpPutResponseHopLimit",
  "HttpProtocolIpv6",
] as const;
const SETTINGS = ["BundleId", "IpAddressType", ...METADATA] as const;

/**
 * Untested. Replacement is disabled. A virtual private server with a fixed
 * monthly price. Deploy doesn't start, stop or resize it.
 *
 * Follows the blueprint `aws/lightsail/instance` at version 1.0.0.
 */
export const LightsailInstance = lightsailInstanceSchema.defineOperations({
  create: async (params, context) => {
    const { InstanceName } = params;
    if (!createdKey(context)) {
      const problem = sourceProblem(params);
      if (problem) throw new Error(problem);
      await createNamed(
        nameOf(InstanceName),
        () => findInstance(InstanceName),
        () => createInstance(params),
      );
    }
    if (METADATA.every((name) => params[name] === undefined)) return;
    // The create call doesn't take the metadata options.
    await finishCreate(NAME, InstanceName, context, async (current) => {
      const live = await findInstance(InstanceName);
      if (!live) {
        throw waiting(`Lightsail to create ${nameOf(InstanceName)}`, current);
      }
      checkSettled(live, current);
      await makeChanges(metadataChanges(live, params), current);
    });
  },

  // The params that can't change are left out.
  read: async ({ InstanceName }, context, params) => {
    checkCreated(NAME, InstanceName);
    const live = await readInstance(InstanceName);
    checkSettled(live, context);
    return {
      InstanceName,
      ...observedSettings<Settings>(SETTINGS, settingsOf(live), params),
      ...observedAddOns(live, params?.AddOns),
      Tags: liveTags(live),
      Arn: live.arn,
      PublicIpAddress: live.publicIpAddress || undefined,
      PrivateIpAddress: live.privateIpAddress || undefined,
      Ipv6Addresses: live.ipv6Addresses ?? [],
      Username: live.username,
    };
  },

  update: async ({ InstanceName }, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await readInstance(InstanceName);
      checkSettled(live, context);
      const changed = (name: keyof LightsailInstanceUpdateParams) =>
        name in patch;
      const problem = bundleProblem(live, params);
      if (problem) throw new Error(problem);
      const changes: Change[] = [];
      if (changed("IpAddressType")) changes.push(...ipChanges(live, params));
      if (METADATA.some(changed)) {
        changes.push(...metadataChanges(live, params));
      }
      if (changed("AddOns")) {
        changes.push(
          ...addOnChanges(InstanceName, live, params.AddOns, state.AddOns),
        );
      }
      if (changed("Tags")) {
        changes.push(...tagChanges(InstanceName, live, params.Tags));
      }
      await makeChanges(changes, context);
    }),

  delete: async ({ InstanceName }, _state, context) =>
    deleteNamed(nameOf(InstanceName), context, {
      find: () => findInstance(InstanceName),
      // Lightsail keeps an instance that has add-ons without this.
      remove: () =>
        lightsailClient().deleteInstance({
          instanceName: InstanceName,
          forceDeleteAddOns: true,
        }),
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this LightsailInstance would delete the files on its system disk and its automatic snapshots.";
    }
    if (!desired) return undefined;
    const removed = removedParam(previous, desired, [
      "IpAddressType",
      ...METADATA,
    ]);
    return (
      removed &&
      `Lightsail has no call that resets ${removed}. Set it to the value that you want instead of removing it.`
    );
  },

  deriveParams: ({ config }) => {
    refusePlainSecret(config, "UserData");
    return {};
  },
});

export type LightsailInstanceInstance = InstanceType<typeof LightsailInstance>;

type LiveInstance = GetInstanceOutput["instance"];

const nameOf = (name: string) => `the instance ${name}`;

async function readInstance(name: string): Promise<LiveInstance> {
  const live = await findInstance(name);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

/** A stopped instance is settled, because deploy doesn't start it. */
const checkSettled = (live: LiveInstance, context: Context) =>
  checkState(
    nameOf(live.name),
    live.state?.name,
    { changing: ["pending"], failed: [] },
    context,
  );

const settingsOf = (live: LiveInstance) =>
  ({
    BundleId: live.bundleId,
    IpAddressType: live.ipAddressType,
    HttpTokens: live.metadataOptions?.httpTokens,
    HttpEndpoint: live.metadataOptions?.httpEndpoint,
    HttpPutResponseHopLimit: live.metadataOptions?.httpPutResponseHopLimit,
    HttpProtocolIpv6: live.metadataOptions?.httpProtocolIpv6,
  }) satisfies Settings;

function sourceProblem(
  params: LightsailInstanceCreateParams,
): string | undefined {
  const problem = restoreProblem(
    params,
    ["InstanceSnapshotName", params.InstanceSnapshotName],
    ["SourceInstanceName", params.SourceInstanceName],
  );
  if (problem) return problem;
  return (params.BlueprintId === undefined) === isCopy(params)
    ? undefined
    : "Set either BlueprintId, or the snapshot that the instance is a copy of.";
}

const isCopy = (params: LightsailInstanceCreateParams) =>
  params.InstanceSnapshotName !== undefined ||
  params.SourceInstanceName !== undefined;

function createInstance(params: LightsailInstanceCreateParams) {
  const lightsail = lightsailClient();
  const request: CreateInstancesFromSnapshotInput = {
    instanceNames: [params.InstanceName],
    availabilityZone: params.AvailabilityZone,
    bundleId: params.BundleId,
    keyPairName: params.KeyPairName,
    userData: params.UserData,
    ipAddressType: params.IpAddressType,
    addOns: params.AddOns?.length ? params.AddOns : undefined,
    tags: tagRequest(params.Tags),
  };
  if (!isCopy(params)) {
    return lightsail.createInstances({
      ...request,
      blueprintId: params.BlueprintId!,
    });
  }
  return lightsail.createInstancesFromSnapshot({
    ...request,
    instanceSnapshotName: params.InstanceSnapshotName,
    sourceInstanceName: params.SourceInstanceName,
    restoreDate: params.RestoreDate,
    useLatestRestorableAutoSnapshot: params.UseLatestRestorableAutoSnapshot,
  });
}

/**
 * Why deploy doesn't change the bundle. This compares with the live instance,
 * so that deploy accepts a change that someone made in Lightsail before.
 */
function bundleProblem(
  live: LiveInstance,
  params: LightsailInstanceUpdateParams,
): string | undefined {
  if (params.BundleId !== live.bundleId) {
    return `${live.name} has the bundle ${live.bundleId}, and deploy can't change it to ${params.BundleId}. Set BundleId to ${live.bundleId}. For another size, make a snapshot and declare another instance from it with its own ID and name. Move the traffic to it, and then remove this one.`;
  }
  const { IpAddressType } = params;
  const current = live.ipAddressType;
  if (
    IpAddressType !== undefined &&
    IpAddressType !== current &&
    [IpAddressType, current].includes("ipv6")
  ) {
    return `${live.name} has the IP address type ${current}. A change to ${IpAddressType} also changes its bundle and its price, so deploy doesn't make it. Change it in Lightsail, and then set IpAddressType and BundleId to the new values.`;
  }
  return undefined;
}

const ipChanges = (
  live: LiveInstance,
  { IpAddressType }: LightsailInstanceUpdateParams,
): Change[] => [
  {
    name: `change the IP address type of ${nameOf(live.name)}`,
    needed: IpAddressType !== undefined && IpAddressType !== live.ipAddressType,
    send: () =>
      lightsailClient().setIpAddressType({
        resourceType: "Instance",
        resourceName: live.name,
        ipAddressType: IpAddressType!,
      }),
  },
];

/**
 * It isn't documented that Lightsail keeps the options that an update leaves
 * out, so the request has the live value of each that config doesn't set.
 */
function metadataChanges(
  live: LiveInstance,
  params: MetadataOptions,
): Change[] {
  const current = settingsOf(live);
  const value = <Name extends (typeof METADATA)[number]>(name: Name) =>
    params[name] ?? current[name];
  return [
    {
      name: `change the metadata options of ${nameOf(live.name)}`,
      needed: METADATA.some((name) => value(name) !== current[name]),
      send: () =>
        lightsailClient().updateInstanceMetadataOptions({
          instanceName: live.name,
          httpTokens: value("HttpTokens"),
          httpEndpoint: value("HttpEndpoint"),
          httpPutResponseHopLimit: value("HttpPutResponseHopLimit"),
          httpProtocolIpv6: value("HttpProtocolIpv6"),
        }),
    },
  ];
}
