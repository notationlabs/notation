// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { DescribeFirewallOutput } from "@notation/blueprints-aws-network-firewall";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  sameValue,
} from "@notation/resource";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { isSet } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { networkFirewallClient } from "./client";
import { NetworkFirewallFirewallPolicy } from "./network-firewall-firewall-policy";
import { NetworkFirewallFirewallPolicyV2 } from "./network-firewall-firewall-policy-v2";
import {
  changeWithToken,
  deleteAndWait,
  descriptionValue,
  encryptionValue,
  nameTaken,
  networkFirewallTags,
  observedEncryption,
  resourceName,
  writeTags,
  type Context,
  type Encryption,
} from "./shared";

const NAME = "NetworkFirewallFirewall";

const values = (
  await optionalPackage(
    "network-firewall",
    () => import("@notation/blueprints-aws-network-firewall/firewall"),
  )
).values;

const subnetMapping = v.strictObject({
  SubnetId: v.pipe(v.string(), v.minLength(1)),
  /** It can't change while the firewall uses the subnet. */
  IPAddressType: v.optional(
    v.picklist(values["SubnetMappings[].IPAddressType"]),
  ),
});
const zoneMapping = v.strictObject({
  /** The ID of the zone, such as `euw2-az1`. */
  AvailabilityZone: v.pipe(
    v.string(),
    v.regex(/^\S{1,128}$/, "Expected the ID of a zone"),
  ),
});

const noRepeats = <T>(name: string, id: (entry: T) => string) =>
  v.check(
    (entries: T[]) => new Set(entries.map(id)).size === entries.length,
    `Expected each ${name} once`,
  );

type SubnetMapping = v.InferOutput<typeof subnetMapping>;
type ZoneMapping = v.InferOutput<typeof zoneMapping>;

export type NetworkFirewallFirewallKey = {
  FirewallArn: string;
  FirewallName: string;
};

export type NetworkFirewallFirewallUpdateParams = {
  FirewallPolicyArn: string;
  SubnetMappings?: SubnetMapping[];
  AvailabilityZoneMappings?: ZoneMapping[];
  DeleteProtection: boolean;
  SubnetChangeProtection: boolean;
  FirewallPolicyChangeProtection: boolean;
  AvailabilityZoneChangeProtection?: boolean;
  Description?: string;
  EncryptionConfiguration?: Encryption;
  EnabledAnalysisTypes?: (typeof values)["EnabledAnalysisTypes"][number][];
  Tags?: Tags;
};

export type NetworkFirewallFirewallCreateParams = {
  FirewallName: string;
  VpcId?: string;
  TransitGatewayId?: string;
} & NetworkFirewallFirewallUpdateParams;

export type NetworkFirewallFirewallSchema = {
  Key: NetworkFirewallFirewallKey;
  CreateParams: NetworkFirewallFirewallCreateParams;
  UpdateParams: NetworkFirewallFirewallUpdateParams;
  ReadResult: {
    EndpointIds: Record<string, string>;
    TransitGatewayAttachmentId?: string;
  };
};

const networkFirewallFirewall = resource<NetworkFirewallFirewallSchema>({
  type: "aws/network-firewall/NetworkFirewallFirewall",
  provider: "@notation/aws/resources/network-firewall",
  deletes: "endpoints, and the traffic that is routed to them",
  untested: true,
  // AWS refuses to delete a policy that a firewall uses.
  blocksDeleteOf: [
    NetworkFirewallFirewallPolicy.type,
    NetworkFirewallFirewallPolicyV2.type,
  ],
});

const networkFirewallFirewallSchema = networkFirewallFirewall.defineSchema({
  FirewallName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: resourceName,
  },
  FirewallArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The policy, of either kind, that says what the firewall does. */
  FirewallPolicyArn: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.maxLength(256),
      v.startsWith("arn:", "Expected the ARN of a firewall policy"),
    ),
  },
  /** The VPC of the firewall. Set this or `TransitGatewayId`. */
  VpcId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^vpc-[0-9a-f]+$/, "Expected the ID of a VPC"),
    ),
  },
  /**
   * The subnets that get an endpoint, for a firewall of a VPC. Use one in
   * each zone, without anything else in it.
   */
  SubnetMappings: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(subnetMapping),
      v.minLength(1),
      noRepeats("subnet", ({ SubnetId }) => SubnetId),
    ),
  },
  /** The transit gateway that the firewall is attached to. */
  TransitGatewayId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^tgw-[0-9a-z]+$/, "Expected the ID of a transit gateway"),
    ),
  },
  /** The zones that get an endpoint, for a firewall of a transit gateway. */
  AvailabilityZoneMappings: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(zoneMapping),
      v.minLength(1),
      noRepeats("zone", ({ AvailabilityZone }) => AvailabilityZone),
    ),
  },
  /** Whether the firewall refuses to be deleted. */
  DeleteProtection: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** Whether the firewall refuses other subnets. */
  SubnetChangeProtection: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** Whether the firewall refuses another policy. */
  FirewallPolicyChangeProtection: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** Whether the firewall of a transit gateway refuses other zones. */
  AvailabilityZoneChangeProtection: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: descriptionValue,
    default: "",
  },
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: encryptionValue,
  },
  /** The kinds of traffic that AWS collects data about for reports. */
  EnabledAnalysisTypes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.picklist(values.EnabledAnalysisTypes)),
    default: [],
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: networkFirewallTags,
    default: {},
  },
  /** The ID of the endpoint in each zone. A route sends traffic to it. */
  EndpointIds: {
    propertyType: "computed",
    presence: "required",
    value: v.record(v.string(), v.string()),
  },
  /** The attachment that the owner of a transit gateway has to accept. */
  TransitGatewayAttachmentId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A firewall with an endpoint in each zone,
 * which checks the traffic that your routes send to it. Create fails when a
 * firewall has the name, and deploy doesn't take it over.
 *
 * Deploy turns off a protection only if config does, and refuses to change
 * what it protects otherwise. Delete refuses a firewall with deletion
 * protection.
 *
 * Follows the blueprint `aws/network-firewall/firewall` at version 1.0.0.
 */
export const NetworkFirewallFirewall =
  networkFirewallFirewallSchema.defineOperations({
    // The blueprint doesn't say what a create with a name in use does, so this
    // looks for one first.
    create: async (params) => {
      const { FirewallName } = params;
      if (await orMissing(describe({ FirewallName }))) {
        throw nameTaken("firewall", FirewallName);
      }
      const client = networkFirewallClient();
      let FirewallArn: string | undefined;
      try {
        const { Firewall } = await client.createFirewall({
          FirewallName,
          FirewallPolicyArn: params.FirewallPolicyArn,
          VpcId: params.VpcId,
          SubnetMappings: params.SubnetMappings,
          TransitGatewayId: params.TransitGatewayId,
          AvailabilityZoneMappings: params.AvailabilityZoneMappings,
          DeleteProtection: params.DeleteProtection,
          SubnetChangeProtection: params.SubnetChangeProtection,
          FirewallPolicyChangeProtection: params.FirewallPolicyChangeProtection,
          AvailabilityZoneChangeProtection:
            params.AvailabilityZoneChangeProtection,
          Description: params.Description || undefined,
          EncryptionConfiguration: params.EncryptionConfiguration,
          EnabledAnalysisTypes: params.EnabledAnalysisTypes?.length
            ? params.EnabledAnalysisTypes
            : undefined,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
        FirewallArn = Firewall?.FirewallArn;
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, client.createFirewall),
        });
      }
      if (!FirewallArn) {
        throw new ResourceCreationUnknownError(
          "Create did not return FirewallArn. Check Network Firewall before retrying.",
        );
      }
      return { FirewallArn };
    },

    // The VPC and the transit gateway can't change, so a read leaves them out.
    read: async (key, context, params) => {
      const output = await describe({ FirewallArn: key.FirewallArn });
      checkSettled(output, context, ["FAILED"]);
      const live = output.Firewall;
      const settings = {
        FirewallPolicyArn: live.FirewallPolicyArn,
        ...(live.SubnetMappings?.length && {
          SubnetMappings: liveSubnets(live, params?.SubnetMappings),
        }),
        ...(live.AvailabilityZoneMappings?.length && {
          AvailabilityZoneMappings: live.AvailabilityZoneMappings.map(
            ({ AvailabilityZone }) => ({ AvailabilityZone }),
          ),
        }),
        DeleteProtection: live.DeleteProtection,
        SubnetChangeProtection: live.SubnetChangeProtection,
        FirewallPolicyChangeProtection: live.FirewallPolicyChangeProtection,
        ...(params?.AvailabilityZoneChangeProtection !== undefined && {
          AvailabilityZoneChangeProtection:
            live.AvailabilityZoneChangeProtection ?? false,
        }),
        Description: live.Description ?? "",
        EncryptionConfiguration: observedEncryption(
          params?.EncryptionConfiguration,
          live.EncryptionConfiguration,
        ),
        EnabledAnalysisTypes: live.EnabledAnalysisTypes ?? [],
        Tags: tagsOfList(live.Tags, "Key", "Value"),
      } as NetworkFirewallFirewallUpdateParams;
      return {
        FirewallArn: key.FirewallArn,
        FirewallName: live.FirewallName,
        ...inConfigOrder(settings, params, [
          "SubnetMappings",
          "AvailabilityZoneMappings",
          "EnabledAnalysisTypes",
        ]),
        EndpointIds: endpointsOf(output),
        TransitGatewayAttachmentId:
          output.FirewallStatus.TransitGatewayAttachmentSyncState
            ?.AttachmentId || undefined,
      };
    },

    // AWS has a call for each setting. Each attempt compares the firewall with
    // config, so one that follows an interrupted deploy continues with what is
    // left.
    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const { FirewallArn } = key;
        const sent = (context?.sent ?? []) as string[];
        const output = await describe({ FirewallArn });
        checkSettled(output, context, sent.length > 0 ? ["FAILED"] : []);
        const step = nextStep(output.Firewall, patch, params);
        if (!step) {
          if ("Tags" in patch) {
            await writeTags(FirewallArn, output.Firewall.Tags, params.Tags);
          }
          return;
        }
        const change = `Network Firewall to change ${step.name} of ${nameOf(key)}`;
        if (sent.includes(step.name)) {
          const stale = Number(context?.stale ?? 0);
          if (stale < STALE_READS) {
            throw waiting(change, context, { stale: stale + 1 });
          }
          throw new Error(
            `AWS accepted the change of ${step.name} for ${nameOf(key)}, but the firewall still has another value. Check it in AWS before you deploy again.`,
          );
        }
        await changeWithToken(nameOf(key), context, () =>
          step.send({ FirewallArn, UpdateToken: output.UpdateToken }),
        );
        throw waiting(change, context, {
          sent: [...sent, step.name],
          stale: 0,
        });
      }),

    delete: ({ FirewallArn, FirewallName }, _state, context) => {
      const firewall = nameOf({ FirewallName });
      return deleteAndWait(firewall, context, {
        read: () => describe({ FirewallArn }),
        check: ({ Firewall, FirewallStatus }) => {
          if (Firewall.DeleteProtection) {
            throw new ResourceDeletionRefusedError(
              `${firewall[0]!.toUpperCase()}${firewall.slice(1)} has deletion protection. Set DeleteProtection to false and deploy, and then delete it.`,
            );
          }
          if (Firewall.NumberOfAssociations > 0) {
            throw new ResourceDeletionRefusedError(
              `Other VPCs still have ${Firewall.NumberOfAssociations} endpoints of ${firewall}. Delete the endpoint associations, then try again.`,
            );
          }
          if (FirewallStatus.Status === "PROVISIONING") {
            throw waiting(`${firewall}, which is PROVISIONING`, context);
          }
        },
        remove: () => networkFirewallClient().deleteFirewall({ FirewallArn }),
        advice:
          "Turn off its logging and delete its endpoint associations, then try again.",
      });
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const differs = (name: keyof NetworkFirewallFirewallUpdateParams) =>
        !isUnknownAfterApply(previous[name]) &&
        !isUnknownAfterApply(desired[name]) &&
        !sameValue(previous[name], desired[name]);
      const entries = (params: Partial<NetworkFirewallFirewallCreateParams>) =>
        Array.isArray(params.SubnetMappings) ? params.SubnetMappings : [];
      for (const { SubnetId, IPAddressType } of entries(desired)) {
        const before = entries(previous).find(
          (entry) => entry.SubnetId === SubnetId,
        )?.IPAddressType;
        if (before && IPAddressType && before !== IPAddressType) {
          return `AWS can't change the IPAddressType of the subnet ${SubnetId} while the firewall uses it. Send its traffic another way, remove the subnet and deploy, then add it again.`;
        }
      }
      for (const [name, protection] of PROTECTED) {
        if (
          previous[protection] === true &&
          desired[protection] === true &&
          differs(name)
        ) {
          return protectedChange(name, protection);
        }
      }
      if (
        previous.EncryptionConfiguration &&
        desired.EncryptionConfiguration === undefined
      ) {
        return 'AWS doesn\'t say what an update without EncryptionConfiguration does. To go back to the key of AWS, set it to { Type: "AWS_OWNED_KMS_KEY" }.';
      }
      if (
        previous.AvailabilityZoneChangeProtection === true &&
        desired.AvailabilityZoneChangeProtection === undefined
      ) {
        return "Set AvailabilityZoneChangeProtection to false instead of removing it.";
      }
      return undefined;
    },

    deriveParams: ({ config }) => {
      const gateway = isSet(config, "TransitGatewayId");
      if (gateway === isSet(config, "VpcId")) {
        throw new Error(
          "Set either VpcId or TransitGatewayId of the firewall.",
        );
      }
      const [place, other] = gateway
        ? (["AvailabilityZoneMappings", "SubnetMappings"] as const)
        : (["SubnetMappings", "AvailabilityZoneMappings"] as const);
      if (!isSet(config, place) || isSet(config, other)) {
        throw new Error(
          `A firewall of a ${gateway ? "transit gateway" : "VPC"} needs ${place}, and takes no ${other}.`,
        );
      }
      if (!gateway && isSet(config, "AvailabilityZoneChangeProtection")) {
        throw new Error(
          "Only a firewall of a transit gateway takes AvailabilityZoneChangeProtection. Set SubnetChangeProtection instead.",
        );
      }
      return {};
    },
  });

export type NetworkFirewallFirewallInstance = InstanceType<
  typeof NetworkFirewallFirewall
>;

type Live = DescribeFirewallOutput["Firewall"];
type Params = NetworkFirewallFirewallUpdateParams;

/** How often a read can show the value from before a change. */
const STALE_READS = 3;

const PROTECTED = [
  ["FirewallPolicyArn", "FirewallPolicyChangeProtection"],
  ["SubnetMappings", "SubnetChangeProtection"],
  ["AvailabilityZoneMappings", "AvailabilityZoneChangeProtection"],
] as const;

const nameOf = ({ FirewallName }: { FirewallName: string }) =>
  `the firewall ${FirewallName}`;

const protectedChange = (name: string, protection: string) =>
  `The firewall is protected against another value of ${name}. To change it, set ${protection} to false in the same deploy.`;

const describe = (
  address: { FirewallArn: string } | { FirewallName: string },
): Promise<DescribeFirewallOutput> =>
  readOrMissing(NAME, () => networkFirewallClient().describeFirewall(address));

/** Returns the subnets, with the address type of those for which config has one. */
const liveSubnets = (live: Live, wanted: SubnetMapping[] | undefined) =>
  (live.SubnetMappings ?? []).map(({ SubnetId, IPAddressType }) => {
    const entry = Array.isArray(wanted)
      ? wanted.find((other) => other.SubnetId === SubnetId)
      : undefined;
    return IPAddressType && (!entry || entry.IPAddressType)
      ? { SubnetId, IPAddressType }
      : { SubnetId };
  });

const endpointsOf = ({ FirewallStatus }: DescribeFirewallOutput) =>
  Object.fromEntries(
    Object.entries(FirewallStatus.SyncStates ?? {}).flatMap(
      ([zone, { Attachment }]) =>
        Attachment?.EndpointId ? [[zone, Attachment.EndpointId]] : [],
    ),
  );

/** Waits until the firewall is ready, and throws if its status is in `failed`. */
function checkSettled(
  { Firewall, FirewallStatus }: DescribeFirewallOutput,
  context: Context,
  failed: string[],
): void {
  const { Status, ConfigurationSyncStateSummary, SyncStates } = FirewallStatus;
  const firewall = nameOf(Firewall);
  const gateway = FirewallStatus.TransitGatewayAttachmentSyncState;
  const attachment = gateway?.TransitGatewayAttachmentStatus;
  const reasons = [
    ...Object.values(SyncStates ?? {}).map(
      ({ Attachment }) => Attachment?.StatusMessage,
    ),
    gateway?.StatusMessage,
  ]
    .filter(Boolean)
    .join(" ");
  if (
    failed.includes(Status) ||
    attachment === "REJECTED" ||
    attachment === "REJECTING"
  ) {
    throw new Error(
      `AWS reports the state ${Status} for ${firewall}${attachment ? `, and ${attachment} for its transit gateway attachment` : ""}. ${reasons ? `${reasons} ` : ""}Fix the cause in AWS. If the firewall can't be repaired, delete it and deploy again.`,
    );
  }
  if (attachment === "PENDING_ACCEPTANCE") {
    throw waiting(
      `the owner of the transit gateway to accept the attachment ${gateway?.AttachmentId ?? ""} of ${firewall}`,
      context,
    );
  }
  if (Status === "PROVISIONING" || Status === "DELETING") {
    throw waiting(
      `${firewall}, which is ${Status}${reasons ? `: ${reasons}` : ""}`,
      context,
    );
  }
  if (ConfigurationSyncStateSummary === "PENDING") {
    throw waiting(`${firewall} to load its policy`, context);
  }
}

type Target = { FirewallArn: string; UpdateToken: string };
type Step = { name: string; send: (target: Target) => Promise<unknown> };

/** Returns the next call that brings the firewall closer to config. */
function nextStep(live: Live, patch: object, params: Params): Step | undefined {
  const firewall = networkFirewallClient();
  const protections: Record<string, (target: Target) => Promise<unknown>> = {
    DeleteProtection: (target) =>
      firewall.updateFirewallDeleteProtection({
        ...target,
        DeleteProtection: params.DeleteProtection,
      }),
    SubnetChangeProtection: (target) =>
      firewall.updateSubnetChangeProtection({
        ...target,
        SubnetChangeProtection: params.SubnetChangeProtection,
      }),
    FirewallPolicyChangeProtection: (target) =>
      firewall.updateFirewallPolicyChangeProtection({
        ...target,
        FirewallPolicyChangeProtection: params.FirewallPolicyChangeProtection,
      }),
    AvailabilityZoneChangeProtection: (target) =>
      firewall.updateAvailabilityZoneChangeProtection({
        ...target,
        AvailabilityZoneChangeProtection:
          params.AvailabilityZoneChangeProtection!,
      }),
  };
  // A protection is off while deploy changes what it protects. Someone else can
  // have turned it on, so this doesn't look at the patch.
  const protection = (wanted: boolean): Step | undefined => {
    for (const [name, send] of Object.entries(protections)) {
      const key = name as keyof Params & keyof Live;
      if (params[key] === wanted && (live[key] ?? false) !== wanted) {
        return { name, send };
      }
    }
    return undefined;
  };
  return (
    protection(false) ??
    placementStep(live, patch, params) ??
    settingStep(live, patch, params) ??
    protection(true)
  );
}

/** The policy, and where the firewall has endpoints. */
function placementStep(
  live: Live,
  patch: object,
  params: Params,
): Step | undefined {
  const firewall = networkFirewallClient();
  const guard = (step: Step, name: (typeof PROTECTED)[number][0]): Step => {
    const protection = PROTECTED.find(([other]) => other === name)![1];
    if (live[protection]) {
      throw new Error(protectedChange(name, protection));
    }
    return step;
  };

  if (
    "FirewallPolicyArn" in patch &&
    live.FirewallPolicyArn !== params.FirewallPolicyArn
  ) {
    return guard(
      {
        name: "FirewallPolicyArn",
        send: (target) =>
          firewall.associateFirewallPolicy({
            ...target,
            FirewallPolicyArn: params.FirewallPolicyArn,
          }),
      },
      "FirewallPolicyArn",
    );
  }

  // New endpoints come first, so that the firewall always has one.
  if ("SubnetMappings" in patch && params.SubnetMappings) {
    const before = (live.SubnetMappings ?? []).map((entry) => entry.SubnetId);
    const after = params.SubnetMappings.map((entry) => entry.SubnetId);
    const added = params.SubnetMappings.filter(
      (entry) => !before.includes(entry.SubnetId),
    );
    const removed = before.filter((id) => !after.includes(id));
    if (added.length > 0) {
      return guard(
        {
          name: "SubnetMappings (new subnets)",
          send: (target) =>
            firewall.associateSubnets({ ...target, SubnetMappings: added }),
        },
        "SubnetMappings",
      );
    }
    if (removed.length > 0) {
      return guard(
        {
          name: "SubnetMappings (removed subnets)",
          send: (target) =>
            firewall.disassociateSubnets({ ...target, SubnetIds: removed }),
        },
        "SubnetMappings",
      );
    }
  }

  if ("AvailabilityZoneMappings" in patch && params.AvailabilityZoneMappings) {
    const has = (zones: ZoneMapping[] | undefined, zone: ZoneMapping) =>
      (zones ?? []).some(
        (entry) => entry.AvailabilityZone === zone.AvailabilityZone,
      );
    const added = params.AvailabilityZoneMappings.filter(
      (zone) => !has(live.AvailabilityZoneMappings, zone),
    );
    const removed = (live.AvailabilityZoneMappings ?? []).filter(
      (zone) => !has(params.AvailabilityZoneMappings, zone),
    );
    if (added.length > 0) {
      return guard(
        {
          name: "AvailabilityZoneMappings (new zones)",
          send: (target) =>
            firewall.associateAvailabilityZones({
              ...target,
              AvailabilityZoneMappings: added,
            }),
        },
        "AvailabilityZoneMappings",
      );
    }
    if (removed.length > 0) {
      return guard(
        {
          name: "AvailabilityZoneMappings (removed zones)",
          send: (target) =>
            firewall.disassociateAvailabilityZones({
              ...target,
              AvailabilityZoneMappings: removed,
            }),
        },
        "AvailabilityZoneMappings",
      );
    }
  }
  return undefined;
}

/** The settings that don't touch the traffic. */
function settingStep(
  live: Live,
  patch: object,
  params: Params,
): Step | undefined {
  const firewall = networkFirewallClient();
  const Description = params.Description ?? "";
  if ("Description" in patch && (live.Description ?? "") !== Description) {
    return {
      name: "Description",
      send: (target) =>
        firewall.updateFirewallDescription({ ...target, Description }),
    };
  }
  const { EncryptionConfiguration } = params;
  if (
    "EncryptionConfiguration" in patch &&
    EncryptionConfiguration &&
    observedEncryption(
      EncryptionConfiguration,
      live.EncryptionConfiguration,
    ) !== EncryptionConfiguration
  ) {
    return {
      name: "EncryptionConfiguration",
      send: (target) =>
        firewall.updateFirewallEncryptionConfiguration({
          ...target,
          EncryptionConfiguration,
        }),
    };
  }
  const EnabledAnalysisTypes = params.EnabledAnalysisTypes ?? [];
  if (
    "EnabledAnalysisTypes" in patch &&
    !sameValue(
      [...(live.EnabledAnalysisTypes ?? [])].sort(),
      [...EnabledAnalysisTypes].sort(),
    )
  ) {
    return {
      name: "EnabledAnalysisTypes",
      send: (target) =>
        firewall.updateFirewallAnalysisSettings({
          ...target,
          EnabledAnalysisTypes,
        }),
    };
  }
  return undefined;
}
