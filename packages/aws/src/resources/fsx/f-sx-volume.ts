// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import type {
  CreateVolumeInput,
  UpdateVolumeInput,
} from "@notation/blueprints-aws-fsx";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import { readOrMissing } from "src/resources/utils/calls";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { waitingLong } from "src/resources/utils/wait-long";
import { fSxClient } from "./client";
import { FSxFileSystem } from "./f-sx-file-system";
import { FSxStorageVirtualMachine } from "./f-sx-storage-virtual-machine";
import {
  cannotRemove,
  changedMembers,
  createError,
  deleteAndWait,
  fsxId,
  MAKE_ANOTHER,
  observedMembers,
  recordedChoice,
  refusedChange,
  skipFinalBackup,
  snapshotsOf,
  updateAndWait,
  volumesOf,
  whole,
  writeTags,
  type LiveVolume,
} from "./shared";

const NAME = "FSxVolume";

const values = (
  await optionalPackage(
    "fsx",
    () => import("@notation/blueprints-aws-fsx/volume"),
  )
).values;

const volumeId = fsxId("fsvol");

const retention = v.strictObject({
  Type: v.picklist(
    values[
      "OntapConfiguration.SnaplockConfiguration.RetentionPeriod.DefaultRetention.Type"
    ],
  ),
  Value: v.optional(whole(0, 65_535)),
});

const ontapConfiguration = v.strictObject({
  StorageVirtualMachineId: fsxId("svm"),
  /** `RW` for a normal volume, `DP` for the target of a replication. */
  OntapVolumeType: v.optional(v.picklist(["RW", "DP"])),
  /** Where clients mount the volume, such as `/orders`. */
  JunctionPath: v.optional(
    v.pipe(
      v.string(),
      v.maxLength(255),
      v.startsWith("/", "Expected a path that starts with /"),
    ),
  ),
  SecurityStyle: v.optional(
    v.picklist(values["OntapConfiguration.SecurityStyle"]),
  ),
  /** Deploy refuses a smaller size later. */
  SizeInBytes: v.optional(whole(0, 22_517_998_000_000_000)),
  StorageEfficiencyEnabled: v.optional(v.boolean()),
  TieringPolicy: v.optional(
    v.strictObject({
      Name: v.picklist(values["OntapConfiguration.TieringPolicy.Name"]),
      CoolingPeriod: v.optional(whole(2, 183)),
    }),
  ),
  SnapshotPolicy: v.optional(
    v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  ),
  CopyTagsToBackups: v.optional(v.boolean()),
  /** Stops everyone from changing or deleting files for a time. */
  SnaplockConfiguration: v.optional(
    v.strictObject({
      SnaplockType: v.picklist(
        values["OntapConfiguration.SnaplockConfiguration.SnaplockType"],
      ),
      AuditLogVolume: v.optional(v.boolean()),
      AutocommitPeriod: v.optional(
        v.strictObject({
          Type: v.picklist(
            values[
              "OntapConfiguration.SnaplockConfiguration.AutocommitPeriod.Type"
            ],
          ),
          Value: v.optional(whole(1, 65_535)),
        }),
      ),
      PrivilegedDelete: v.optional(
        v.picklist(
          values["OntapConfiguration.SnaplockConfiguration.PrivilegedDelete"],
        ),
      ),
      RetentionPeriod: v.optional(
        v.strictObject({
          DefaultRetention: retention,
          MinimumRetention: retention,
          MaximumRetention: retention,
        }),
      ),
      VolumeAppendModeEnabled: v.optional(v.boolean()),
    }),
  ),
  VolumeStyle: v.optional(v.picklist(values["OntapConfiguration.VolumeStyle"])),
  AggregateConfiguration: v.optional(
    v.strictObject({
      Aggregates: v.optional(
        v.pipe(
          v.array(
            v.pipe(
              v.string(),
              v.regex(/^aggr[0-9]{1,2}$/, "Expected a name such as aggr1"),
            ),
          ),
          v.maxLength(6),
        ),
      ),
      ConstituentsPerAggregate: v.optional(whole(1, 200)),
    }),
  ),
  /** Makes the volume a clone of another one. */
  CloneConfiguration: v.optional(
    v.strictObject({
      ParentVolumeId: volumeId,
      SnapshotId: v.optional(
        v.pipe(
          v.string(),
          v.regex(
            /^(fs)?volsnap-[0-9a-f]{8,}$/,
            "Expected the ID of a snapshot",
          ),
        ),
      ),
    }),
  ),
});

const line = v.pipe(
  v.string(),
  v.regex(/^[ -~]{1,128}$/, "Expected 1 to 128 ASCII characters"),
);

const openZFSConfiguration = v.strictObject({
  /** The volume above this one, such as the root volume of the file system. */
  ParentVolumeId: volumeId,
  /** `-1` removes the reservation. */
  StorageCapacityReservationGiB: v.optional(whole(-1)),
  /** `-1` removes the limit. */
  StorageCapacityQuotaGiB: v.optional(whole(-1)),
  RecordSizeKiB: v.optional(whole(4, 4_096)),
  DataCompressionType: v.optional(
    v.picklist(values["OpenZFSConfiguration.DataCompressionType"]),
  ),
  CopyTagsToSnapshots: v.optional(v.boolean()),
  /** The snapshot that the volume starts with. */
  OriginSnapshot: v.optional(
    v.strictObject({
      SnapshotARN: v.pipe(
        v.string(),
        v.maxLength(512),
        v.startsWith("arn:", "Expected the ARN of a snapshot"),
      ),
      CopyStrategy: v.picklist(
        values["OpenZFSConfiguration.OriginSnapshot.CopyStrategy"],
      ),
    }),
  ),
  ReadOnly: v.optional(v.boolean()),
  NfsExports: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          ClientConfigurations: v.pipe(
            v.array(
              v.strictObject({
                Clients: line,
                Options: v.pipe(v.array(line), v.minLength(1), v.maxLength(20)),
              }),
            ),
            v.maxLength(25),
          ),
        }),
      ),
      v.maxLength(1),
    ),
  ),
  UserAndGroupQuotas: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          Type: v.picklist(
            values["OpenZFSConfiguration.UserAndGroupQuotas[].Type"],
          ),
          Id: whole(0),
          StorageCapacityQuotaGiB: whole(0),
        }),
      ),
      v.maxLength(500),
      v.check(
        (quotas) => new Set(quotas.map(quotaId)).size === quotas.length,
        "Expected one quota for each user and group",
      ),
    ),
  ),
});

type Ontap = v.InferOutput<typeof ontapConfiguration>;
type OpenZFS = v.InferOutput<typeof openZFSConfiguration>;
type VolumeType = (typeof values)["VolumeType"][number];

export type FSxVolumeKey = { VolumeId: string };

export type FSxVolumeUpdateParams = {
  Name: string;
  OntapConfiguration?: Ontap;
  OpenZFSConfiguration?: OpenZFS;
  SkipFinalBackup: boolean;
  Tags?: Tags;
};

export type FSxVolumeCreateParams = {
  VolumeType: VolumeType;
  BackupId?: string;
} & FSxVolumeUpdateParams;

export type FSxVolumeSchema = {
  Key: FSxVolumeKey;
  CreateParams: FSxVolumeCreateParams;
  UpdateParams: FSxVolumeUpdateParams;
  ReadResult: {
    ResourceARN: string;
    FileSystemId: string;
    VolumePath?: string;
  };
};

const fSxVolume = resource<FSxVolumeSchema>({
  type: "aws/fsx/FSxVolume",
  provider: "@notation/aws/resources/fsx",
  deletes: "files and snapshots",
  untested: true,
  blocksDeleteOf: [FSxFileSystem.type, FSxStorageVirtualMachine.type],
});

const fSxVolumeSchema = fSxVolume.defineSchema({
  VolumeId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  VolumeType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.VolumeType),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[^\u0000\u0085\u2028\u2029\r\n]{1,203}$/,
        "Expected 1 to 203 characters in a single line",
      ),
    ),
  },
  /** The backup of an ONTAP volume that the volume starts with. */
  BackupId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: fsxId("backup"),
  },
  /** The settings of a volume of the type `ONTAP`. */
  OntapConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: ontapConfiguration,
  },
  /** The settings of a volume of the type `OPENZFS`. */
  OpenZFSConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: openZFSConfiguration,
  },
  ...skipFinalBackup,
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  ResourceARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  FileSystemId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Where clients mount an OpenZFS volume, such as `/fsx/orders`. */
  VolumePath: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/** The settings that AWS can change, by the param that holds them. */
const UPDATABLE = {
  OntapConfiguration: [
    "JunctionPath",
    "SecurityStyle",
    "SizeInBytes",
    "StorageEfficiencyEnabled",
    "TieringPolicy",
    "SnapshotPolicy",
    "CopyTagsToBackups",
    "SnaplockConfiguration",
  ],
  OpenZFSConfiguration: [
    "StorageCapacityReservationGiB",
    "StorageCapacityQuotaGiB",
    "RecordSizeKiB",
    "DataCompressionType",
    "ReadOnly",
    "NfsExports",
    "UserAndGroupQuotas",
  ],
} as const;
type Configuration = keyof typeof UPDATABLE;

const configurationOf = (type: string): Configuration =>
  type === "ONTAP" ? "OntapConfiguration" : "OpenZFSConfiguration";

/**
 * Untested. Replacement is disabled. A volume of an ONTAP or OpenZFS file
 * system. **Delete removes the files and the snapshots of the volume.** It
 * refuses an OpenZFS volume that still has a volume below it or a snapshot, and
 * never bypasses the retention of SnapLock.
 *
 * AWS has no way to find a volume that an interrupted create made, so look for
 * an extra one before you deploy again.
 *
 * Follows the blueprint `aws/fsx/volume` at version 1.0.0.
 */
export const FSxVolume = fSxVolumeSchema.defineOperations({
  create: async (params) => {
    const fsx = fSxClient();
    const common = {
      ClientRequestToken: randomUUID(),
      Name: params.Name,
      Tags: tagList(params.Tags, "Key", "Value"),
    };
    const OntapConfiguration =
      params.OntapConfiguration as CreateVolumeInput["OntapConfiguration"];
    let VolumeId: string | undefined;
    try {
      const { Volume } = params.BackupId
        ? await fsx.createVolumeFromBackup({
            ...common,
            BackupId: params.BackupId,
            OntapConfiguration,
          })
        : await fsx.createVolume({
            ...common,
            VolumeType: params.VolumeType,
            OntapConfiguration,
            OpenZFSConfiguration: params.OpenZFSConfiguration,
          });
      VolumeId = Volume?.VolumeId;
    } catch (error) {
      throw createError(error);
    }
    if (!VolumeId) {
      throw new ResourceCreationUnknownError(
        "Create did not return VolumeId. Check FSx before retrying.",
      );
    }
    return { VolumeId };
  },

  // The type, the backup and the members that AWS can't change are left out, or
  // returned as config has them.
  read: async (key, context, params) => {
    const live = await readVolume(key);
    checkSettled(live, context);
    const name = configurationOf(live.VolumeType);
    return {
      VolumeId: key.VolumeId,
      Name: live.Name,
      ...(params?.[name] && {
        [name]: observedMembers<object>(
          params[name],
          liveSettings(live, params),
          UPDATABLE[name],
        ),
      }),
      Tags: tagsOfList(live.Tags, "Key", "Value"),
      ResourceARN: live.ResourceARN,
      FileSystemId: live.FileSystemId,
      VolumePath: live.OpenZFSConfiguration?.VolumePath || undefined,
    };
  },

  update: (key, patch, params, _state, context) =>
    updateAndWait(nameOf(key), context, {
      action: "VOLUME_UPDATE",
      read: () => readVolume(key),
      changing: CHANGING,
      plan: (live) => {
        const request = updateRequest(live, patch, params);
        return (
          request &&
          (() =>
            fSxClient().updateVolume({
              ...request,
              VolumeId: key.VolumeId,
              ClientRequestToken: randomUUID(),
            }))
        );
      },
      finish: async (live) => {
        if ("Tags" in patch) await writeTags(live, params.Tags);
      },
    }),

  delete: (key, state, context) =>
    deleteAndWait(nameOf(key), context, {
      read: () => readVolume(key),
      changing: CHANGING,
      failure,
      plan: async (live) => {
        const { VolumeId } = key;
        const SkipFinalBackup = recordedChoice(nameOf(key), state);
        const ClientRequestToken = randomUUID();
        if (live.VolumeType === "ONTAP") {
          return () =>
            fSxClient().deleteVolume({
              VolumeId,
              ClientRequestToken,
              OntapConfiguration: { SkipFinalBackup },
            });
        }
        await refuseParent(live);
        return () => fSxClient().deleteVolume({ VolumeId, ClientRequestToken });
      },
      advice:
        "Remove what still uses it, such as a replication or an S3 access point. A volume with SnapLock can't be deleted while it retains files.",
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this FSxVolume would delete its files and snapshots.";
    }
    if (!desired) return undefined;
    for (const name of [
      "OntapConfiguration",
      "OpenZFSConfiguration",
    ] as const) {
      const refused = refusedChange(
        name,
        previous[name],
        desired[name],
        UPDATABLE[name],
      );
      if (refused) return refused;
    }
    const ontap = [previous.OntapConfiguration, desired.OntapConfiguration];
    if (ontap.some(isUnknownAfterApply)) return undefined;
    const locks = ontap.map((entry) => entry?.SnaplockConfiguration);
    if (!locks.some(isUnknownAfterApply)) {
      const [before, after] = locks;
      if (before?.SnaplockType !== after?.SnaplockType) {
        return `AWS can't change SnaplockType later. ${MAKE_ANOTHER}`;
      }
    }
    const [before, after] = ontap.map((entry) => entry?.SizeInBytes);
    if (
      typeof before === "number" &&
      typeof after === "number" &&
      after < before
    ) {
      return shrinks(before, after);
    }
    const quotas = [previous, desired].map(({ OpenZFSConfiguration }) =>
      isUnknownAfterApply(OpenZFSConfiguration)
        ? undefined
        : OpenZFSConfiguration?.UserAndGroupQuotas,
    );
    if (quotas.every(Array.isArray)) {
      const [old, wanted] = quotas as NonNullable<
        OpenZFS["UserAndGroupQuotas"]
      >[];
      const removed = old!.find(
        (quota) => !wanted!.some((entry) => quotaId(entry) === quotaId(quota)),
      );
      if (removed) return cannotRemove(`the quota of ${quotaId(removed)}`);
    }
    return undefined;
  },

  deriveParams: ({ config }) => {
    const type = knownValue(config, "VolumeType");
    if (type) {
      const wanted = configurationOf(type);
      const other =
        type === "ONTAP" ? "OpenZFSConfiguration" : "OntapConfiguration";
      if (!isSet(config, wanted) || isSet(config, other)) {
        throw new Error(
          `A volume of the type ${type} needs ${wanted}, and takes no ${other}.`,
        );
      }
      if (type === "OPENZFS" && isSet(config, "BackupId")) {
        throw new Error("Only a volume of the type ONTAP takes a BackupId.");
      }
      if (
        type === "OPENZFS" &&
        knownValue(config, "SkipFinalBackup") === false
      ) {
        throw new Error(
          "AWS can't make a last backup of an OpenZFS volume. Set SkipFinalBackup to true to accept that deleting the volume loses its files.",
        );
      }
    }
    return {};
  },
});

export type FSxVolumeInstance = InstanceType<typeof FSxVolume>;

const CHANGING = ["CREATING", "PENDING"];

const nameOf = ({ VolumeId }: FSxVolumeKey) => `the volume ${VolumeId}`;

/** Names the user or group that a quota is for. */
function quotaId({ Type, Id }: { Type: string; Id: number }): string {
  return `${Type} ${Id}`;
}

const shrinks = (before: number, after: number) =>
  `SizeInBytes would go from ${before} to ${after}. AWS doesn't say what a smaller size does to the files of a volume, so deploy only makes it larger. ${MAKE_ANOTHER}`;

const failure = (live: LiveVolume) => {
  const { Message, OntapError } = live.LifecycleTransitionReason ?? {};
  const text = [Message, OntapError?.Message].filter(Boolean).join(" ");
  return text ? `${text} ` : "";
};

async function readVolume({ VolumeId }: FSxVolumeKey): Promise<LiveVolume> {
  const { Volumes } = await readOrMissing(NAME, () =>
    fSxClient().describeVolumes({ VolumeIds: [VolumeId] }),
  );
  const live = Volumes?.find((volume) => volume.VolumeId === VolumeId);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

function checkSettled(
  live: LiveVolume,
  context: Parameters<typeof waitingLong>[1],
): void {
  const volume = nameOf(live);
  if (live.Lifecycle === "FAILED") {
    throw new Error(
      `AWS reports FAILED for ${volume}. ${failure(live)}Fix the cause. Check that the volume holds no files, delete it in AWS and deploy again.`,
    );
  }
  if (live.Lifecycle === "MISCONFIGURED") {
    throw new Error(
      `AWS reports MISCONFIGURED for ${volume}. ${failure(live)}Fix the cause in AWS, then deploy again. Don't delete the volume, because it can hold files.`,
    );
  }
  if ([...CHANGING, "DELETING"].includes(live.Lifecycle)) {
    throw waitingLong(`${volume}, which is ${live.Lifecycle}`, context);
  }
}

/** Returns the live settings, with only the quotas that config sets. */
function liveSettings(
  live: LiveVolume,
  params: Partial<FSxVolumeUpdateParams> | undefined,
): object | undefined {
  if (live.VolumeType === "ONTAP") return live.OntapConfiguration;
  const settings = live.OpenZFSConfiguration;
  const wanted = params?.OpenZFSConfiguration?.UserAndGroupQuotas;
  if (!Array.isArray(wanted) || !settings?.UserAndGroupQuotas) return settings;
  // AWS can list quotas that it made itself.
  const ids = wanted.map(quotaId);
  return {
    ...settings,
    UserAndGroupQuotas: settings.UserAndGroupQuotas.filter((quota) =>
      ids.includes(quotaId(quota)),
    ),
  };
}

/**
 * Returns the live SnapLock settings that are on, for those that config doesn't
 * have. AWS doesn't say what an update does to one that it leaves out, and
 * without a retention period, files could be deleted too soon. `PrivilegedDelete`
 * is left out, because it can have a value that nobody can set again.
 */
function unsetSnaplock(
  live: NonNullable<LiveVolume["OntapConfiguration"]>["SnaplockConfiguration"],
): object {
  const { AuditLogVolume, VolumeAppendModeEnabled } = live ?? {};
  const { AutocommitPeriod, RetentionPeriod } = live ?? {};
  return {
    ...(AuditLogVolume && { AuditLogVolume }),
    ...(VolumeAppendModeEnabled && { VolumeAppendModeEnabled }),
    ...(AutocommitPeriod && { AutocommitPeriod }),
    ...(RetentionPeriod && { RetentionPeriod }),
  };
}

/** Returns what differs from config, or undefined if nothing does. */
function updateRequest(
  live: LiveVolume,
  patch: object,
  params: FSxVolumeUpdateParams,
): Omit<UpdateVolumeInput, "VolumeId"> | undefined {
  const request: Record<string, unknown> = {};
  if ("Name" in patch && params.Name !== live.Name) request.Name = params.Name;
  const name = configurationOf(live.VolumeType);
  if (name in patch) {
    const changes = changedMembers(
      params[name],
      liveSettings(live, params),
      UPDATABLE[name],
    );
    const size = live.OntapConfiguration?.SizeInBytes;
    if (size !== undefined && Number(changes.SizeInBytes) < size) {
      throw new Error(shrinks(size, Number(changes.SizeInBytes)));
    }
    if (changes.SnaplockConfiguration) {
      // An update doesn't take the type, which can't change.
      const { SnaplockType: _, ...rest } = changes.SnaplockConfiguration as {
        SnaplockType: string;
      };
      changes.SnaplockConfiguration = {
        ...unsetSnaplock(live.OntapConfiguration?.SnaplockConfiguration),
        ...rest,
      };
    }
    if (Object.keys(changes).length > 0) request[name] = changes;
  }
  return Object.keys(request).length > 0 ? request : undefined;
}

/**
 * Refuses to delete an OpenZFS volume that has more data below it. AWS has an
 * option to delete that too, which deploy never sends.
 */
async function refuseParent(live: LiveVolume): Promise<void> {
  const { VolumeId, FileSystemId } = live;
  const children = (await volumesOf(FileSystemId)).filter(
    ({ OpenZFSConfiguration }) =>
      OpenZFSConfiguration?.ParentVolumeId === VolumeId,
  );
  const snapshots = await snapshotsOf(VolumeId);
  const found = [
    ...children.map((child) => child.VolumeId),
    ...snapshots.map((snapshot) => snapshot.SnapshotId),
  ];
  if (found.length === 0) return;
  throw new ResourceDeletionRefusedError(
    `The volume ${VolumeId} still has volumes or snapshots: ${found.join(", ")}. Notation never deletes them with the volume. Check that nobody needs them and delete them, then try again.`,
  );
}
