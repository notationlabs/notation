// Checking level: standard
import { Buffer } from "node:buffer";
import * as v from "valibot";
import { errorMetadata } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  DescribeInstanceAttributeInput,
  ModifyInstanceAttributeInput,
} from "@notation/blueprints-aws-ec2";
import { ec2Client } from "src/resources/ec2/client";
import { EC2SecurityGroup } from "src/resources/ec2/ec2-security-group";
import { EC2Subnet } from "src/resources/ec2/ec2-subnet";
import {
  launchTemplateData,
  type LaunchTemplateData,
} from "src/resources/ec2/launch-template-data";
import {
  configureNew,
  createdId,
  createOnce,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import {
  encodeUserData,
  readUserData,
  userDataParam,
} from "src/resources/ec2/user-data";
import { inConfigOrder } from "src/resources/utils/config-order";
import { mapToStandardError } from "src/resources/utils/errors";
import { onlyConfigured } from "src/resources/utils/only-configured";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";

const { entries } = launchTemplateData;

const launchTemplate = v.strictObject({
  LaunchTemplateId: v.string(),
  /** A version number, `$Default` or `$Latest`. `$Default` if left out. */
  Version: v.optional(v.string()),
});

type Data = LaunchTemplateData;

export type EC2InstanceUpdateParams = {
  InstanceType?: Data["InstanceType"];
  UserData?: string;
  EbsOptimized?: boolean;
  SecurityGroupIds?: string[];
  SourceDestCheck?: boolean;
  DisableApiTermination?: boolean;
  DisableApiStop?: boolean;
  InstanceInitiatedShutdownBehavior?: Data["InstanceInitiatedShutdownBehavior"];
  MetadataOptions?: Data["MetadataOptions"];
  Monitoring?: { Enabled: boolean };
  CreditSpecification?: Data["CreditSpecification"];
  MaintenanceOptions?: Data["MaintenanceOptions"];
  Tags?: Tags;
};

export type EC2InstanceCreateParams = EC2InstanceUpdateParams & {
  LaunchTemplate?: v.InferOutput<typeof launchTemplate>;
  ImageId?: string;
  KeyName?: string;
  SubnetId?: string;
  PrivateIpAddress?: string;
  Ipv6AddressCount?: number;
  NetworkInterfaces?: Data["NetworkInterfaces"];
  IamInstanceProfile?: Data["IamInstanceProfile"];
  BlockDeviceMappings?: Data["BlockDeviceMappings"];
  Placement?: Data["Placement"];
  CpuOptions?: Data["CpuOptions"];
  CapacityReservationSpecification?: Data["CapacityReservationSpecification"];
  HibernationOptions?: Data["HibernationOptions"];
  LicenseSpecifications?: Data["LicenseSpecifications"];
  EnclaveOptions?: Data["EnclaveOptions"];
  PrivateDnsNameOptions?: Data["PrivateDnsNameOptions"];
  InstanceMarketOptions?: Data["InstanceMarketOptions"];
  NetworkPerformanceOptions?: Data["NetworkPerformanceOptions"];
};

export type EC2InstanceSchema = {
  Key: { InstanceId: string };
  CreateParams: EC2InstanceCreateParams;
  UpdateParams: EC2InstanceUpdateParams;
  ReadResult: {
    PrivateIpAddress?: string;
    PublicIpAddress?: string;
    PrivateDnsName?: string;
    PublicDnsName?: string;
    VpcId?: string;
    AvailabilityZone?: string;
  };
};

const ec2Instance = resource<EC2InstanceSchema>({
  type: "aws/ec2/EC2Instance",
  provider: "@notation/aws/resources/ec2",
  deletes: "data, except on volumes that outlive it",
  // EC2 refuses to delete a subnet or a security group of an instance.
  blocksDeleteOf: [EC2Subnet.type, EC2SecurityGroup.type],
  readLagsCreate: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const address = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

const ec2InstanceSchema = ec2Instance.defineSchema({
  InstanceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Gives the settings that the config leaves out. */
  LaunchTemplate: { ...fixed, value: launchTemplate },
  /** An AMI, or `resolve:ssm:` and the name of a parameter that holds one. */
  ImageId: { ...fixed, value: v.string() },
  KeyName: { ...fixed, value: v.string() },
  /** A subnet of the default VPC if it is left out. */
  SubnetId: { ...fixed, value: v.string() },
  PrivateIpAddress: { ...fixed, value: v.string() },
  Ipv6AddressCount: {
    ...fixed,
    value: v.pipe(v.number(), v.integer(), v.minValue(0)),
  },
  NetworkInterfaces: { ...fixed, value: entries.NetworkInterfaces.wrapped },
  IamInstanceProfile: { ...fixed, value: entries.IamInstanceProfile.wrapped },
  BlockDeviceMappings: { ...fixed, value: entries.BlockDeviceMappings.wrapped },
  Placement: { ...fixed, value: entries.Placement.wrapped },
  CpuOptions: { ...fixed, value: entries.CpuOptions.wrapped },
  CapacityReservationSpecification: {
    ...fixed,
    value: entries.CapacityReservationSpecification.wrapped,
  },
  HibernationOptions: { ...fixed, value: entries.HibernationOptions.wrapped },
  LicenseSpecifications: {
    ...fixed,
    value: entries.LicenseSpecifications.wrapped,
  },
  EnclaveOptions: { ...fixed, value: entries.EnclaveOptions.wrapped },
  PrivateDnsNameOptions: {
    ...fixed,
    value: entries.PrivateDnsNameOptions.wrapped,
  },
  /** Spot options. Deploy refuses a persistent Spot request. */
  InstanceMarketOptions: {
    ...fixed,
    value: entries.InstanceMarketOptions.wrapped,
  },
  NetworkPerformanceOptions: {
    ...fixed,
    value: entries.NetworkPerformanceOptions.wrapped,
  },
  /** EC2 can change it only while the instance is stopped. */
  InstanceType: { ...optional, value: entries.InstanceType.wrapped },
  /** EC2 can change it only while the instance is stopped. */
  UserData: userDataParam,
  /** EC2 can change it only while the instance is stopped. */
  EbsOptimized: { ...optional, value: v.boolean() },
  SecurityGroupIds: {
    ...optional,
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  /** Set it to false for an instance that forwards traffic, such as a NAT. */
  SourceDestCheck: { ...optional, value: v.boolean(), default: true },
  /** Whether EC2 and deploy refuse to terminate the instance. */
  DisableApiTermination: { ...optional, value: v.boolean() },
  DisableApiStop: { ...optional, value: v.boolean() },
  InstanceInitiatedShutdownBehavior: {
    ...optional,
    value: entries.InstanceInitiatedShutdownBehavior.wrapped,
  },
  MetadataOptions: { ...optional, value: entries.MetadataOptions.wrapped },
  /** Whether CloudWatch gets metrics each minute, which AWS charges for. */
  Monitoring: {
    ...optional,
    value: v.strictObject({ Enabled: v.boolean() }),
  },
  CreditSpecification: {
    ...optional,
    value: entries.CreditSpecification.wrapped,
  },
  MaintenanceOptions: {
    ...optional,
    value: entries.MaintenanceOptions.wrapped,
  },
  /** With a launch template, deploy leaves the tags that it adds. */
  Tags: { ...optional, value: tagsValue, default: {} },
  PublicIpAddress: address,
  PrivateDnsName: address,
  PublicDnsName: address,
  VpcId: address,
  AvailabilityZone: address,
} as const);

/**
 * An EC2 instance. Deploy never stops, starts or replaces it. So a change that
 * needs a stopped instance fails until you stop it, and a change to a setting
 * that EC2 fixes at the launch is refused. Deploy ignores a setting that the
 * config leaves out, except for `SourceDestCheck` and `Tags`.
 *
 * Follows the blueprint `aws/ec2/instance` at version 2.0.0.
 */
export const EC2Instance = ec2InstanceSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    let InstanceId = createdId(context);
    if (!InstanceId) {
      const { SourceDestCheck, Tags, UserData, ...settings } = params;
      const { Instances } = await createOnce(context, (ClientToken) =>
        ec2.runInstances({
          ...settings,
          UserData:
            UserData === undefined ? undefined : encodeUserData(UserData),
          MinCount: 1,
          MaxCount: 1,
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "instance"),
        }),
      );
      InstanceId = Instances[0]!.InstanceId;
    }
    const id = InstanceId;
    if (params.SourceDestCheck === false) {
      await configureNew(id, context, {
        configure: () =>
          ec2.modifyInstanceAttribute({
            InstanceId: id,
            SourceDestCheck: { Value: false },
          }),
        delete: () => ec2.terminateInstances({ InstanceIds: [id] }),
      });
    }
    return { InstanceId: id };
  },

  // The fixed fields are left out. A difference in one of them would replace
  // the instance and its data.
  read: async (key, context, params) => {
    const id = key.InstanceId;
    const instance = await describe(id);
    const state = instance.State?.Name;
    if (state === "terminated") {
      const reason = instance.StateReason?.Message;
      throw new ResourceNotFoundError(
        `The instance ${id} was terminated${reason ? `: ${reason}` : ""}`,
      );
    }
    const options = instance.MetadataOptions;
    if (
      state === "pending" ||
      state === "shutting-down" ||
      state === "stopping" ||
      (state === "running" && options?.State === "pending")
    ) {
      throw waiting(`the instance ${id}, which is ${state}`, context);
    }
    const monitoring = instance.Monitoring?.State;
    return inConfigOrder(
      {
        ...key,
        InstanceType: instance.InstanceType,
        EbsOptimized: instance.EbsOptimized,
        ...(params?.MetadataOptions && {
          MetadataOptions: onlyConfigured(
            options,
            params.MetadataOptions,
          ) as Data["MetadataOptions"],
        }),
        Monitoring: {
          Enabled: monitoring === "enabled" || monitoring === "pending",
        },
        ...(params?.MaintenanceOptions && {
          MaintenanceOptions: onlyConfigured(
            instance.MaintenanceOptions,
            params.MaintenanceOptions,
          ) as Data["MaintenanceOptions"],
        }),
        ...(await readAttributes(id, params)),
        Tags: managedTags(tagsOfList(instance.Tags, "Key", "Value"), params),
        PrivateIpAddress: instance.PrivateIpAddress,
        PublicIpAddress: instance.PublicIpAddress,
        PrivateDnsName: instance.PrivateDnsName,
        PublicDnsName: instance.PublicDnsName,
        VpcId: instance.VpcId,
        AvailabilityZone: instance.Placement?.AvailabilityZone,
      },
      params,
      ["SecurityGroupIds"],
    );
  },

  update: async (key, patch, params, state) => {
    const id = key.InstanceId;
    const ec2 = ec2Client();
    const instance = await describe(id);
    // First, because these are the changes that EC2 can refuse for a running
    // instance. It takes one attribute in a call.
    const stopped = await needsStop(id, patch, instance);
    if (Object.keys(stopped).length > 0 && instance.State?.Name !== "stopped") {
      throw new Error(
        `EC2 can change ${Object.keys(stopped).join(" and ")} only while the instance ${id} is stopped, and deploy doesn't stop it. Stop the instance, deploy again, and then start it. Data on instance store volumes is lost when it stops.`,
      );
    }
    const attributes: Attributes = {
      ...stopped,
      ...("SecurityGroupIds" in patch &&
        params.SecurityGroupIds && { Groups: params.SecurityGroupIds }),
      ...("SourceDestCheck" in patch && {
        SourceDestCheck: { Value: params.SourceDestCheck ?? true },
      }),
      ...given("DisableApiTermination", patch),
      ...given("DisableApiStop", patch),
      ...given("InstanceInitiatedShutdownBehavior", patch),
    };
    try {
      for (const [name, value] of Object.entries(attributes)) {
        await ec2.modifyInstanceAttribute({ InstanceId: id, [name]: value });
      }
      if (patch.MetadataOptions) {
        await ec2.modifyInstanceMetadataOptions({
          InstanceId: id,
          ...params.MetadataOptions,
        });
      }
      if (patch.MaintenanceOptions) {
        await ec2.modifyInstanceMaintenanceOptions({
          InstanceId: id,
          ...params.MaintenanceOptions,
        });
      }
      if (patch.Monitoring) {
        const InstanceIds = [id];
        await (params.Monitoring?.Enabled
          ? ec2.monitorInstances({ InstanceIds })
          : ec2.unmonitorInstances({ InstanceIds }));
      }
      if (patch.CreditSpecification && params.CreditSpecification) {
        await setCredits(id, params.CreditSpecification.CpuCredits);
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const live = tagsOfList(instance.Tags, "Key", "Value");
      const current = managedTags(live, params, state.Tags);
      await setTags(id, current, params.Tags ?? {});
    }
  },

  delete: async ({ InstanceId }, _state, context) => {
    let instance;
    try {
      instance = await describe(InstanceId);
    } catch (error) {
      if (ResourceNotFoundError.is(error)) return;
      throw error;
    }
    const state = instance.State?.Name;
    if (state === "terminated") return;
    if (state !== "shutting-down") {
      await remove(() =>
        ec2Client().terminateInstances({ InstanceIds: [InstanceId] }),
      );
    }
    throw waiting(`the instance ${InstanceId} to terminate`, context);
  },

  rejectChange: (previous, desired, { replace }) =>
    replace
      ? "EC2 fixes this setting at the launch, and replacing the instance would delete its data. Declare another instance with its own ID, move to it, then remove this one."
      : !desired && previous.DisableApiTermination
        ? "Termination protection of the instance is on. Set DisableApiTermination to false and deploy, before you remove the instance."
        : undefined,

  deriveParams: ({ config }) => {
    const spot = config.InstanceMarketOptions?.SpotOptions;
    if (spot?.SpotInstanceType === "persistent") {
      throw new Error(
        "Deploy can't cancel a persistent Spot request, which starts another instance after this one is terminated. Use one-time.",
      );
    }
    return {};
  },
});

export type EC2InstanceInstance = InstanceType<typeof EC2Instance>;

const describe = (InstanceId: string) =>
  readOne("The instance", async () => {
    const { Reservations } = await ec2Client().describeInstances({
      InstanceIds: [InstanceId],
    });
    return (Reservations ?? []).flatMap(({ Instances }) => Instances ?? []);
  });

type Attributes = Omit<ModifyInstanceAttributeInput, "InstanceId">;

const given = <
  K extends
    | "DisableApiTermination"
    | "DisableApiStop"
    | "InstanceInitiatedShutdownBehavior"
    | "EbsOptimized"
    | "InstanceType",
>(
  name: K,
  patch: EC2InstanceUpdateParams,
): Attributes =>
  patch[name] === undefined ? {} : { [name]: { Value: patch[name] } };

/** Returns the changes that EC2 makes only to a stopped instance. */
async function needsStop(
  id: string,
  patch: EC2InstanceUpdateParams,
  live: Awaited<ReturnType<typeof describe>>,
): Promise<Attributes> {
  const changes: Attributes = {
    ...(patch.InstanceType !== live.InstanceType &&
      given("InstanceType", patch)),
    ...(patch.EbsOptimized !== live.EbsOptimized &&
      given("EbsOptimized", patch)),
  };
  const text = patch.UserData;
  if (text == null) return changes;
  // Deploy sends a credential again when its source doesn't track changes.
  const { UserData } = await attribute(id, "userData");
  if (UserData?.Value === encodeUserData(text)) return changes;
  return { ...changes, UserData: { Value: Buffer.from(text, "utf8") } };
}

async function attribute(
  InstanceId: string,
  Attribute: DescribeInstanceAttributeInput["Attribute"],
) {
  try {
    return await ec2Client().describeInstanceAttribute({
      InstanceId,
      Attribute,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Reads what EC2 returns one by one, and only what the config sets. */
async function readAttributes(
  id: string,
  params: EC2InstanceUpdateParams | undefined,
) {
  const has = (name: keyof EC2InstanceUpdateParams) =>
    params?.[name] !== undefined;
  const [groups, sourceDest, termination, stop, shutdown, userData, credits] =
    await Promise.all([
      has("SecurityGroupIds") && attribute(id, "groupSet"),
      has("SourceDestCheck") && attribute(id, "sourceDestCheck"),
      has("DisableApiTermination") && attribute(id, "disableApiTermination"),
      has("DisableApiStop") && attribute(id, "disableApiStop"),
      has("InstanceInitiatedShutdownBehavior") &&
        attribute(id, "instanceInitiatedShutdownBehavior"),
      has("UserData") && attribute(id, "userData"),
      has("CreditSpecification") && readCredits(id),
    ]);
  const text =
    userData && readUserData(userData.UserData?.Value, params?.UserData);
  return {
    ...(groups && {
      SecurityGroupIds: (groups.Groups ?? []).map(({ GroupId }) => GroupId),
    }),
    ...(sourceDest && {
      SourceDestCheck: sourceDest.SourceDestCheck?.Value ?? true,
    }),
    ...(termination && {
      DisableApiTermination: termination.DisableApiTermination?.Value ?? false,
    }),
    ...(stop && { DisableApiStop: stop.DisableApiStop?.Value ?? false }),
    ...(shutdown && {
      InstanceInitiatedShutdownBehavior:
        shutdown.InstanceInitiatedShutdownBehavior?.Value,
    }),
    ...(text &&
      text.UserData !== undefined && {
        UserData: text.UserData ?? "(no user data)",
      }),
    ...(credits && { CreditSpecification: { CpuCredits: credits } }),
  };
}

async function readCredits(id: string) {
  try {
    const { InstanceCreditSpecifications } =
      await ec2Client().describeInstanceCreditSpecifications({
        InstanceIds: [id],
      });
    return InstanceCreditSpecifications?.[0]?.CpuCredits;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

type CpuCredits = NonNullable<Data["CreditSpecification"]>["CpuCredits"];

async function setCredits(
  InstanceId: string,
  CpuCredits: CpuCredits,
): Promise<void> {
  const { UnsuccessfulInstanceCreditSpecifications } =
    await ec2Client().modifyInstanceCreditSpecification({
      InstanceCreditSpecifications: [{ InstanceId, CpuCredits }],
    });
  // EC2 reports a refusal in a successful answer.
  const refusal = UnsuccessfulInstanceCreditSpecifications?.[0]?.Error;
  if (refusal) {
    throw new Error(
      `EC2 refused the CreditSpecification of ${InstanceId}: ${refusal.Code}: ${refusal.Message}`,
    );
  }
}

/**
 * Returns the tags that deploy compares and removes. A launch template can add
 * tags of its own, so with one only the tags of the config count, and those
 * that it had before.
 */
function managedTags(
  live: Tags,
  params: EC2InstanceCreateParams | undefined,
  before: Tags = {},
): Tags {
  if (!params?.LaunchTemplate) return live;
  const names = new Set(Object.keys({ ...before, ...params.Tags }));
  return Object.fromEntries(
    Object.entries(live).filter(([name]) => names.has(name)),
  );
}
