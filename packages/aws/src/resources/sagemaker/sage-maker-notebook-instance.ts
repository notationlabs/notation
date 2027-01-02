// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import type { UpdateNotebookInstanceInput } from "@notation/blueprints-aws-sagemaker";
import { optionalPackage } from "src/resources/utils/optional-package";
import { change, removedParam } from "src/resources/utils/calls";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { sageMakerClient } from "./client";
import {
  checkSettled,
  createNew,
  deleteAndWait,
  findLive,
  fixedParam,
  keptSetting,
  plainUrl,
  readTags,
  resourceName,
  STALE_READS,
  tagsParam,
  text,
  waitingLong,
  waitsSince,
  whole,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/notebook-instance"),
  )
).values;

type Values = typeof values;

/** The name of a code repository in SageMaker, or the URL of one. */
const repository = v.union(
  [resourceName, plainUrl],
  "Expected the name of a code repository in SageMaker, or an https:// URL without a user name, a password or a query, because the state would store them as plain text",
);
const metadataService = v.strictObject({
  MinimumInstanceMetadataServiceVersion: v.picklist(["1", "2"]),
});

export type SageMakerNotebookInstanceKey = { NotebookInstanceName: string };

export type SageMakerNotebookInstanceUpdateParams = {
  InstanceType: Values["InstanceType"][number];
  RoleArn: string;
  VolumeSizeInGB?: number;
  IpAddressType?: Values["IpAddressType"][number];
  PlatformIdentifier?: string;
  RootAccess?: Values["RootAccess"][number];
  InstanceMetadataServiceConfiguration?: v.InferOutput<typeof metadataService>;
  LifecycleConfigName?: string | null;
  DefaultCodeRepository?: string | null;
  AdditionalCodeRepositories?: string[];
  Tags?: Tags;
};

export type SageMakerNotebookInstanceCreateParams =
  SageMakerNotebookInstanceKey &
    SageMakerNotebookInstanceUpdateParams & {
      SubnetId?: string;
      SecurityGroupIds?: string[];
      KmsKeyId?: string;
      DirectInternetAccess?: Values["DirectInternetAccess"][number];
    };

export type SageMakerNotebookInstanceSchema = {
  Key: SageMakerNotebookInstanceKey;
  CreateParams: SageMakerNotebookInstanceCreateParams;
  UpdateParams: SageMakerNotebookInstanceUpdateParams;
  ReadResult: {
    NotebookInstanceArn?: string;
    Url?: string;
    NetworkInterfaceId?: string;
  };
};

const KIND = "a notebook instance";

/** The settings that an update can change, but not remove. */
const KEPT = [
  "InstanceType",
  "RoleArn",
  "VolumeSizeInGB",
  "IpAddressType",
  "PlatformIdentifier",
  "RootAccess",
  "InstanceMetadataServiceConfiguration",
] as const;

/** The settings that an update can remove, each with an option of its own. */
const REMOVABLE = [
  "LifecycleConfigName",
  "DefaultCodeRepository",
  "AdditionalCodeRepositories",
] as const;

const SETTINGS = [...KEPT, ...REMOVABLE] as const;

const CHANGING = [
  "Pending",
  "Stopping",
  "Updating",
  "PendingMaintenance",
  "InMaintenance",
];

const setting = <const Value extends v.GenericSchema>(value: Value) =>
  ({ propertyType: "param", presence: "optional", value }) as const;
const fixed = <const Value extends v.GenericSchema>(
  name: string,
  value: Value,
) =>
  ({
    ...setting(value),
    immutable: true,
    rejectReplace: fixedParam(KIND, name),
  }) as const;
const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

/**
 * Untested. Replacement is disabled. A managed instance that runs Jupyter.
 * Create starts it, and fails when an instance with the name exists. Deploy
 * changes only a stopped instance, and doesn't stop or start one for it. A
 * delete stops the instance first.
 *
 * Follows the blueprint `aws/sagemaker/notebook-instance` at version 1.0.0.
 */
export const SageMakerNotebookInstance =
  resource<SageMakerNotebookInstanceSchema>({
    type: "aws/sagemaker/SageMakerNotebookInstance",
    provider: "@notation/aws/resources/sagemaker",
    deletes: "files on the storage volume of the notebook instance",
    requireCreateResult: true,
    untested: true,
    // SageMaker creates a network interface in the subnet, with the groups.
    blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
  })
    .defineSchema({
      NotebookInstanceName: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: resourceName,
        rejectReplace: fixedParam(KIND, "NotebookInstanceName"),
      },
      InstanceType: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(values.InstanceType),
      },
      /** The IAM role that the notebooks and the lifecycle scripts use. */
      RoleArn: { propertyType: "param", presence: "required", value: text },
      SubnetId: fixed("SubnetId", text),
      SecurityGroupIds: fixed(
        "SecurityGroupIds",
        v.pipe(v.array(text), v.maxLength(5)),
      ),
      /** The key that encrypts the storage volume. */
      KmsKeyId: fixed("KmsKeyId", text),
      /** `Disabled` needs a `SubnetId`. */
      DirectInternetAccess: fixed(
        "DirectInternetAccess",
        v.picklist(values.DirectInternetAccess),
      ),
      /** The size of the storage volume. It can only grow. */
      VolumeSizeInGB: setting(whole(5, 16_384)),
      IpAddressType: setting(v.picklist(values.IpAddressType)),
      /** The version of the environment, such as `notebook-al2023-v1`. */
      PlatformIdentifier: setting(text),
      /** Whether the users are root. Lifecycle scripts always are. */
      RootAccess: setting(v.picklist(values.RootAccess)),
      InstanceMetadataServiceConfiguration: setting(metadataService),
      /** A config with scripts that run as root when the instance starts. */
      LifecycleConfigName: {
        ...setting(v.nullable(resourceName)),
        default: null,
      },
      DefaultCodeRepository: {
        ...setting(v.nullable(repository)),
        default: null,
      },
      AdditionalCodeRepositories: {
        ...setting(v.pipe(v.array(repository), v.maxLength(3))),
        default: [],
      },
      Tags: tagsParam,
      NotebookInstanceArn: output,
      /** The address of Jupyter. It opens only for a signed-in user. */
      Url: output,
      NetworkInterfaceId: output,
    } as const)
    .defineOperations({
      create: async (params) => {
        await createNew(
          nameOf(params),
          () => find(params),
          () =>
            sageMakerClient().createNotebookInstance({
              NotebookInstanceName: params.NotebookInstanceName,
              InstanceType: params.InstanceType,
              RoleArn: params.RoleArn,
              SubnetId: params.SubnetId,
              SecurityGroupIds: params.SecurityGroupIds,
              KmsKeyId: params.KmsKeyId,
              DirectInternetAccess: params.DirectInternetAccess,
              VolumeSizeInGB: params.VolumeSizeInGB,
              IpAddressType: params.IpAddressType,
              PlatformIdentifier: params.PlatformIdentifier,
              RootAccess: params.RootAccess,
              InstanceMetadataServiceConfiguration:
                params.InstanceMetadataServiceConfiguration,
              LifecycleConfigName: params.LifecycleConfigName || undefined,
              DefaultCodeRepository: params.DefaultCodeRepository || undefined,
              AdditionalCodeRepositories: params.AdditionalCodeRepositories
                ?.length
                ? params.AdditionalCodeRepositories
                : undefined,
              Tags: tagList(params.Tags, "Key", "Value"),
            }),
        );
      },

      // The params that can't change are left out.
      read: async (key, context, params) => {
        const live = await read(key);
        checkSettled(
          nameOf(key),
          stateOf(live),
          { changing: [...CHANGING, "Deleting"], failed: ["Failed"] },
          context,
        );
        return {
          NotebookInstanceName: key.NotebookInstanceName,
          ...observedOf(settingsOf(live), params),
          Tags: await readTags(live.NotebookInstanceArn),
          NotebookInstanceArn: live.NotebookInstanceArn,
          Url: live.Url || undefined,
          NetworkInterfaceId: live.NetworkInterfaceId || undefined,
        };
      },

      update: (key, patch, params, _state, context) =>
        keepContext(context, async () => {
          const live = await read(key);
          checkSettled(
            nameOf(key),
            stateOf(live),
            { changing: [...CHANGING, "Deleting"], failed: ["Failed"] },
            context,
          );
          if (!context?.updated && differs(settingsOf(live), patch, params)) {
            const smaller = smallerVolume(
              live.VolumeSizeInGB,
              params.VolumeSizeInGB,
            );
            if (smaller) throw new Error(smaller);
            if (live.NotebookInstanceStatus !== "Stopped") {
              throw new Error(
                `SageMaker changes only a stopped notebook instance, and ${nameOf(key)} is ${live.NotebookInstanceStatus}. Save the work in it, stop it in SageMaker and deploy again. Then start it again yourself.`,
              );
            }
            await change(() =>
              sageMakerClient().updateNotebookInstance(
                updateRequest(key, settingsOf(live), patch, params),
              ),
            );
            throw waitingLong(`SageMaker to update ${nameOf(key)}`, context, {
              updated: true,
            });
          }
          if ("Tags" in patch) {
            await writeTags(live.NotebookInstanceArn, params.Tags);
          }
        }),

      delete: (key, _state, context) =>
        deleteAndWait(nameOf(key), context, {
          find: async () => {
            const live = await find(key);
            return live && stateOf(live);
          },
          changing: CHANGING,
          prepare: async ({ status }) => {
            if (status !== "InService") return;
            const wait = (done?: { stoppedAt: number }) =>
              waitingLong(`SageMaker to stop ${nameOf(key)}`, context, done);
            if (
              context?.stoppedAt !== undefined &&
              waitsSince(context, "stoppedAt") <= STALE_READS
            ) {
              throw wait();
            }
            await change(() =>
              sageMakerClient().stopNotebookInstance({
                NotebookInstanceName: key.NotebookInstanceName,
              }),
            );
            throw wait({ stoppedAt: Number(context?.waits ?? 0) });
          },
          remove: () =>
            sageMakerClient().deleteNotebookInstance({
              NotebookInstanceName: key.NotebookInstanceName,
            }),
        }),

      rejectChange: (previous, desired, { replace }) => {
        if (replace || !desired) return undefined;
        const removed = removedParam(previous, desired, KEPT);
        if (removed) return keptSetting(removed);
        return smallerVolume(previous.VolumeSizeInGB, desired.VolumeSizeInGB);
      },
    });

export type SageMakerNotebookInstanceInstance = InstanceType<
  typeof SageMakerNotebookInstance
>;

type Live = NonNullable<Awaited<ReturnType<typeof find>>>;

const nameOf = (key: SageMakerNotebookInstanceKey) =>
  `the notebook instance ${key.NotebookInstanceName}`;

const stateOf = (live: Live) => ({
  status: live.NotebookInstanceStatus,
  reason: live.FailureReason,
});

/** Returns the live settings by the names of the params. */
const settingsOf = (live: Live) =>
  ({
    ...live,
    LifecycleConfigName: live.NotebookInstanceLifecycleConfigName,
  }) as unknown as SageMakerNotebookInstanceUpdateParams;

/** Returns the live values of the settings that config sets or can remove. */
function observedOf(
  live: SageMakerNotebookInstanceUpdateParams,
  params: SageMakerNotebookInstanceUpdateParams | undefined,
) {
  const observed = observedSettings(SETTINGS, live, params);
  return {
    ...observed,
    LifecycleConfigName: live.LifecycleConfigName ?? null,
    DefaultCodeRepository: live.DefaultCodeRepository ?? null,
    AdditionalCodeRepositories:
      observed.AdditionalCodeRepositories ??
      live.AdditionalCodeRepositories ??
      [],
  };
}

/**
 * Whether the instance differs from config. After a refused update, the patch
 * still has settings that config has changed back.
 */
function differs(
  live: SageMakerNotebookInstanceUpdateParams,
  patch: object,
  params: SageMakerNotebookInstanceUpdateParams,
): boolean {
  const observed: Partial<SageMakerNotebookInstanceUpdateParams> = observedOf(
    live,
    params,
  );
  return SETTINGS.some(
    (name) =>
      name in patch && !sameValue(observed[name] ?? null, params[name] ?? null),
  );
}

const find = ({ NotebookInstanceName }: SageMakerNotebookInstanceKey) => {
  const sageMaker = sageMakerClient();
  return findLive(
    () => sageMaker.describeNotebookInstance({ NotebookInstanceName }),
    {
      name: NotebookInstanceName,
      page: async (NextToken) => {
        const page = await sageMaker.listNotebookInstances({
          NameContains: NotebookInstanceName,
          NextToken,
        });
        return {
          names: (page.NotebookInstances ?? []).map(
            (entry) => entry.NotebookInstanceName,
          ),
          next: page.NextToken,
        };
      },
    },
  );
};

async function read(key: SageMakerNotebookInstanceKey) {
  const live = await find(key);
  if (!live) {
    throw new ResourceNotFoundError("SageMakerNotebookInstance was not found");
  }
  return live;
}

const smallerVolume = (before: unknown, after: unknown) =>
  typeof before === "number" && typeof after === "number" && after < before
    ? `The volume of a notebook instance can't shrink. Set VolumeSizeInGB to ${before} or more.`
    : undefined;

/**
 * Sends the live value of each setting that config leaves out, because some,
 * such as `RootAccess` and `VolumeSizeInGB`, have a documented default.
 */
function updateRequest(
  key: SageMakerNotebookInstanceKey,
  live: SageMakerNotebookInstanceUpdateParams,
  patch: object,
  params: SageMakerNotebookInstanceUpdateParams,
): UpdateNotebookInstanceInput {
  const { LifecycleConfigName, DefaultCodeRepository } = params;
  const repositories = params.AdditionalCodeRepositories ?? [];
  return {
    NotebookInstanceName: key.NotebookInstanceName,
    ...settingsToSend<
      Pick<SageMakerNotebookInstanceUpdateParams, (typeof KEPT)[number]>
    >(KEPT, live, patch, params),
    ...("LifecycleConfigName" in patch &&
      (LifecycleConfigName
        ? { LifecycleConfigName }
        : { DisassociateLifecycleConfig: true })),
    ...("DefaultCodeRepository" in patch &&
      (DefaultCodeRepository
        ? { DefaultCodeRepository }
        : { DisassociateDefaultCodeRepository: true })),
    ...("AdditionalCodeRepositories" in patch &&
      (repositories.length > 0
        ? { AdditionalCodeRepositories: repositories }
        : { DisassociateAdditionalCodeRepositories: true })),
  };
}
