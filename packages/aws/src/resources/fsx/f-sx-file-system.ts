// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import type {
  CreateFileSystemInput,
  DescribeFileSystemsOutput,
  UpdateFileSystemInput,
} from "@notation/blueprints-aws-fsx";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import { readOrMissing } from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { waitingLong } from "src/resources/utils/wait-long";
import { fSxClient } from "./client";
import {
  cannotRemove,
  changedMembers,
  createError,
  deleteAndWait,
  fsxId,
  MAKE_ANOTHER,
  observed,
  observedMembers,
  recordedChoice,
  refusedChange,
  skipFinalBackup,
  updateAndWait,
  volumesOf,
  whole,
  writeTags,
} from "./shared";

const NAME = "FSxFileSystem";

const values = (
  await optionalPackage(
    "fsx",
    () => import("@notation/blueprints-aws-fsx/file-system"),
  )
).values;

const line = (max: number, min = 1) =>
  v.pipe(
    v.string(),
    v.minLength(min),
    v.maxLength(max),
    v.regex(/^[^\u0000\u0085\u2028\u2029\r\n]*$/, "Expected a single line"),
  );
const destinationArn = v.pipe(
  v.string(),
  v.maxLength(1_024),
  v.startsWith("arn:", "Expected an ARN"),
);
const subnetId = fsxId("subnet");

/** When AWS makes backups and applies updates, in UTC. */
const schedule = {
  /** A day from 1 (Monday) to 7 and a time, such as `7:03:30`. */
  WeeklyMaintenanceStartTime: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^[1-7]:([01]\d|2[0-3]):[0-5]\d$/,
        "Expected a day from 1 to 7 and a time, such as 7:03:30",
      ),
    ),
  ),
  /** A time such as `02:00`. */
  DailyAutomaticBackupStartTime: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected a time such as 02:00"),
    ),
  ),
  /**
   * `0` turns automatic backups off. Deploy lowers it only with
   * `DeleteOlderBackups`.
   */
  AutomaticBackupRetentionDays: v.optional(whole(0, 90)),
};

const diskIops = v.optional(
  v.strictObject({
    Mode: v.picklist(values["WindowsConfiguration.DiskIopsConfiguration.Mode"]),
    Iops: v.optional(whole(0)),
  }),
);

const readCache = v.optional(
  v.strictObject({
    SizingMode: v.picklist(
      values["OpenZFSConfiguration.ReadCacheConfiguration.SizingMode"],
    ),
    SizeGiB: v.optional(whole(0)),
  }),
);

const auditLevel = v.picklist(
  values["WindowsConfiguration.AuditLogConfiguration.FileAccessAuditLogLevel"],
);

const windowsConfiguration = v.strictObject({
  ThroughputCapacity: whole(8),
  DeploymentType: v.optional(
    v.picklist(values["WindowsConfiguration.DeploymentType"]),
  ),
  PreferredSubnetId: v.optional(subnetId),
  /** The directory of AWS Directory Service that the file system joins. */
  ActiveDirectoryId: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^d-[0-9a-f]{10}$/, "Expected the ID of a directory"),
    ),
  ),
  /** Your own directory. Its password goes in `ActiveDirectoryPassword`. */
  SelfManagedActiveDirectoryConfiguration: v.optional(
    v.strictObject({
      DomainName: line(255),
      OrganizationalUnitDistinguishedName: v.optional(line(2_000)),
      FileSystemAdministratorsGroup: v.optional(line(256)),
      UserName: v.optional(line(256)),
      /** The secret with the user and the password, in place of both. */
      DomainJoinServiceAccountSecret: v.optional(
        v.pipe(
          v.string(),
          v.maxLength(1_024),
          v.regex(
            /^arn:[^:]+:secretsmanager:[a-z0-9-]+:\d{12}:secret:.+$/,
            "Expected the ARN of a secret",
          ),
        ),
      ),
      DnsIps: v.pipe(v.array(line(45)), v.minLength(1), v.maxLength(3)),
    }),
  ),
  ...schedule,
  CopyTagsToBackups: v.optional(v.boolean()),
  AuditLogConfiguration: v.optional(
    v.strictObject({
      FileAccessAuditLogLevel: auditLevel,
      FileShareAccessAuditLogLevel: auditLevel,
      AuditLogDestination: v.optional(destinationArn),
    }),
  ),
  DiskIopsConfiguration: diskIops,
  FsrmConfiguration: v.optional(
    v.strictObject({
      FsrmServiceEnabled: v.boolean(),
      EventLogDestination: v.optional(destinationArn),
    }),
  ),
});

const lustreConfiguration = v.strictObject({
  DeploymentType: v.optional(
    v.picklist(values["LustreConfiguration.DeploymentType"]),
  ),
  PerUnitStorageThroughput: v.optional(whole(12, 1_000)),
  ThroughputCapacity: v.optional(whole(4_000, 2_000_000)),
  /** The S3 path that the file system shows as files. */
  ImportPath: v.optional(line(4_357, 3)),
  ExportPath: v.optional(line(4_357, 3)),
  ImportedFileChunkSize: v.optional(whole(1, 512_000)),
  AutoImportPolicy: v.optional(
    v.picklist(values["LustreConfiguration.AutoImportPolicy"]),
  ),
  DriveCacheType: v.optional(
    v.picklist(values["LustreConfiguration.DriveCacheType"]),
  ),
  DataCompressionType: v.optional(
    v.picklist(values["LustreConfiguration.DataCompressionType"]),
  ),
  EfaEnabled: v.optional(v.boolean()),
  ...schedule,
  CopyTagsToBackups: v.optional(v.boolean()),
  LogConfiguration: v.optional(
    v.strictObject({
      Level: v.picklist(values["LustreConfiguration.LogConfiguration.Level"]),
      Destination: v.optional(destinationArn),
    }),
  ),
  RootSquashConfiguration: v.optional(
    v.strictObject({
      RootSquash: v.optional(
        v.pipe(
          v.string(),
          v.regex(
            /^\d{1,10}:\d{1,10}$/,
            "Expected a user and a group, such as 65534:65534",
          ),
        ),
      ),
      NoSquashNids: v.optional(v.pipe(v.array(line(43, 11)), v.maxLength(64))),
    }),
  ),
  MetadataConfiguration: v.optional(
    v.strictObject({
      Mode: v.picklist(
        values["LustreConfiguration.MetadataConfiguration.Mode"],
      ),
      Iops: v.optional(whole(1_500, 192_000)),
    }),
  ),
  DataReadCacheConfiguration: readCache,
});

/** Where a file system in several zones has its address. */
const endpoint = {
  PreferredSubnetId: v.optional(subnetId),
  EndpointIpAddressRange: v.optional(line(17, 9)),
  EndpointIpv6AddressRange: v.optional(line(43, 4)),
  /** The route tables that get a route to the file system. */
  RouteTableIds: v.optional(
    v.pipe(
      v.array(fsxId("rtb")),
      v.maxLength(50),
      v.check(
        (ids) => new Set(ids).size === ids.length,
        "Expected each route table once",
      ),
    ),
  ),
};

const ontapConfiguration = v.strictObject({
  DeploymentType: v.picklist(values["OntapConfiguration.DeploymentType"]),
  ThroughputCapacity: v.optional(whole(8)),
  ThroughputCapacityPerHAPair: v.optional(whole(128)),
  HAPairs: v.optional(whole(1, 12)),
  ...endpoint,
  ...schedule,
  DiskIopsConfiguration: diskIops,
});

const openZFSConfiguration = v.strictObject({
  DeploymentType: v.picklist(values["OpenZFSConfiguration.DeploymentType"]),
  ThroughputCapacity: whole(8),
  ...endpoint,
  ...schedule,
  CopyTagsToBackups: v.optional(v.boolean()),
  CopyTagsToVolumes: v.optional(v.boolean()),
  DiskIopsConfiguration: diskIops,
  ReadCacheConfiguration: readCache,
  /** What the root volume starts with. Deploy can't change it later. */
  RootVolumeConfiguration: v.optional(
    v.strictObject({
      RecordSizeKiB: v.optional(whole(4, 4_096)),
      DataCompressionType: v.optional(
        v.picklist(
          values[
            "OpenZFSConfiguration.RootVolumeConfiguration.DataCompressionType"
          ],
        ),
      ),
      NfsExports: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              ClientConfigurations: v.pipe(
                v.array(
                  v.strictObject({
                    Clients: line(128),
                    Options: v.pipe(
                      v.array(line(128)),
                      v.minLength(1),
                      v.maxLength(20),
                    ),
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
                values[
                  "OpenZFSConfiguration.RootVolumeConfiguration.UserAndGroupQuotas[].Type"
                ],
              ),
              Id: whole(0),
              StorageCapacityQuotaGiB: whole(0),
            }),
          ),
          v.maxLength(500),
        ),
      ),
      CopyTagsToSnapshots: v.optional(v.boolean()),
      ReadOnly: v.optional(v.boolean()),
    }),
  ),
});

type Type = (typeof values)["FileSystemType"][number];

export type FSxFileSystemKey = { FileSystemId: string };

export type FSxFileSystemUpdateParams = {
  StorageCapacity?: number;
  StorageType?: (typeof values)["StorageType"][number];
  FileSystemTypeVersion?: string;
  NetworkType?: (typeof values)["NetworkType"][number];
  WindowsConfiguration?: v.InferOutput<typeof windowsConfiguration>;
  LustreConfiguration?: v.InferOutput<typeof lustreConfiguration>;
  OntapConfiguration?: v.InferOutput<typeof ontapConfiguration>;
  OpenZFSConfiguration?: v.InferOutput<typeof openZFSConfiguration>;
  FsxAdminPassword?: string;
  ActiveDirectoryPassword?: string;
  SkipFinalBackup: boolean;
  DeleteOlderBackups?: boolean;
  Tags?: Tags;
};

export type FSxFileSystemCreateParams = {
  FileSystemType: Type;
  SubnetIds: string[];
  SecurityGroupIds?: string[];
  KmsKeyId?: string;
  BackupId?: string;
} & FSxFileSystemUpdateParams;

type Endpoint = {
  DNSName?: string;
  IpAddresses?: string[];
  Ipv6Addresses?: string[];
};

export type FSxFileSystemSchema = {
  Key: FSxFileSystemKey;
  CreateParams: FSxFileSystemCreateParams;
  UpdateParams: FSxFileSystemUpdateParams;
  ReadResult: {
    ResourceARN: string;
    VpcId?: string;
    DNSName?: string;
    MountName?: string;
    RootVolumeId?: string;
    Endpoints?: { Intercluster?: Endpoint; Management?: Endpoint };
  };
};

const fSxFileSystem = resource<FSxFileSystemSchema>({
  type: "aws/fsx/FSxFileSystem",
  provider: "@notation/aws/resources/fsx",
  deletes: "files, automatic backups and snapshots",
  untested: true,
  // The network interfaces of a file system use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const endpointValue = v.object({
  DNSName: v.optional(v.string()),
  IpAddresses: v.optional(v.array(v.string())),
  Ipv6Addresses: v.optional(v.array(v.string())),
});

const fSxFileSystemSchema = fSxFileSystem.defineSchema({
  FileSystemId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  FileSystemType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.FileSystemType),
  },
  /** One subnet, or two for a file system in several zones. */
  SubnetIds: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.array(subnetId), v.minLength(1), v.maxLength(50)),
  },
  /** The groups of the new network interfaces. Change them with EC2 later. */
  SecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(fsxId("sg")), v.maxLength(50)),
  },
  /** The key that encrypts the files. */
  KmsKeyId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(2_048)),
  },
  /** The backup that a Windows, Lustre or OpenZFS file system starts with. */
  BackupId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: fsxId("backup"),
  },
  /** In GiB. Deploy refuses a smaller value later. */
  StorageCapacity: {
    propertyType: "param",
    presence: "optional",
    value: whole(0),
  },
  StorageType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.StorageType),
  },
  /** The version of Lustre, such as `2.15`. */
  FileSystemTypeVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(20),
      v.regex(/^\d+(\.\d+)*$/, "Expected a version such as 2.15"),
    ),
  },
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.NetworkType),
  },
  WindowsConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: windowsConfiguration,
  },
  LustreConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: lustreConfiguration,
  },
  OntapConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: ontapConfiguration,
  },
  OpenZFSConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: openZFSConfiguration,
  },
  /**
   * The password of the user `fsxadmin` of an ONTAP file system, as a credential
   * of another resource, such as `password.credentials.value`. Deploy refuses
   * plain text, because the state would contain it.
   */
  FsxAdminPassword: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: line(50, 8),
  },
  /**
   * The password of the `UserName` in
   * `SelfManagedActiveDirectoryConfiguration`, as a credential of another
   * resource.
   */
  ActiveDirectoryPassword: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: line(256),
  },
  ...skipFinalBackup,
  /**
   * Lets deploy lower `AutomaticBackupRetentionDays`, which can delete automatic
   * backups. AWS doesn't get this param.
   */
  DeleteOlderBackups: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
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
  VpcId: {
    propertyType: "computed",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The name that clients mount. An ONTAP file system has `Endpoints`. */
  DNSName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** What a Lustre client mounts, after the DNS name. */
  MountName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The volume of an OpenZFS file system that holds all others. */
  RootVolumeId: {
    propertyType: "computed",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** Where to manage and replicate an ONTAP file system. */
  Endpoints: {
    propertyType: "computed",
    presence: "optional",
    value: v.object({
      Intercluster: v.optional(endpointValue),
      Management: v.optional(endpointValue),
    }),
  },
} as const);

const CONFIGURATIONS = {
  WINDOWS: "WindowsConfiguration",
  LUSTRE: "LustreConfiguration",
  ONTAP: "OntapConfiguration",
  OPENZFS: "OpenZFSConfiguration",
} as const satisfies Record<Type, keyof FSxFileSystemUpdateParams>;
type Configuration = (typeof CONFIGURATIONS)[Type];

const DIRECTORY = "SelfManagedActiveDirectoryConfiguration";
const RETENTION = "AutomaticBackupRetentionDays";

/** The settings that AWS can change, by the param that holds them. */
const UPDATABLE: Record<Configuration, readonly string[]> = {
  WindowsConfiguration: [
    DIRECTORY,
    "ThroughputCapacity",
    ...Object.keys(schedule),
    "AuditLogConfiguration",
    "DiskIopsConfiguration",
    "FsrmConfiguration",
  ],
  LustreConfiguration: [
    "PerUnitStorageThroughput",
    "ThroughputCapacity",
    "AutoImportPolicy",
    "DataCompressionType",
    ...Object.keys(schedule),
    "LogConfiguration",
    "RootSquashConfiguration",
    "MetadataConfiguration",
    "DataReadCacheConfiguration",
  ],
  OntapConfiguration: [
    "ThroughputCapacity",
    "ThroughputCapacityPerHAPair",
    "HAPairs",
    "EndpointIpv6AddressRange",
    "RouteTableIds",
    ...Object.keys(schedule),
    "DiskIopsConfiguration",
  ],
  OpenZFSConfiguration: [
    "ThroughputCapacity",
    "EndpointIpv6AddressRange",
    "RouteTableIds",
    ...Object.keys(schedule),
    "CopyTagsToBackups",
    "CopyTagsToVolumes",
    "DiskIopsConfiguration",
    "ReadCacheConfiguration",
  ],
};
const UPDATABLE_DIRECTORY = [
  "UserName",
  "DomainJoinServiceAccountSecret",
  "DnsIps",
];
const SETTINGS = [
  "StorageCapacity",
  "StorageType",
  "FileSystemTypeVersion",
  "NetworkType",
] as const;
const PASSWORDS = ["FsxAdminPassword", "ActiveDirectoryPassword"] as const;

/**
 * Untested. Replacement is disabled. A file system for Windows, Lustre, ONTAP
 * or OpenZFS. **Delete removes its files, its automatic backups and its
 * snapshots.** It refuses a file system that still has volumes other than the
 * root volume.
 *
 * AWS has no way to find a file system that an interrupted create made, so look
 * for an extra one before you deploy again.
 *
 * Follows the blueprint `aws/fsx/file-system` at version 1.0.0.
 */
export const FSxFileSystem = refuseCredentials(
  fSxFileSystemSchema.defineOperations({
    create: async (params) => {
      const fsx = fSxClient();
      const common = {
        ClientRequestToken: randomUUID(),
        SubnetIds: params.SubnetIds,
        SecurityGroupIds: params.SecurityGroupIds,
        KmsKeyId: params.KmsKeyId,
        StorageCapacity: params.StorageCapacity,
        StorageType: params.StorageType,
        FileSystemTypeVersion: params.FileSystemTypeVersion,
        NetworkType: params.NetworkType,
        WindowsConfiguration: windowsRequest(params),
        LustreConfiguration:
          params.LustreConfiguration as CreateFileSystemInput["LustreConfiguration"],
        OpenZFSConfiguration:
          params.OpenZFSConfiguration as CreateFileSystemInput["OpenZFSConfiguration"],
        Tags: tagList(params.Tags, "Key", "Value"),
      };
      let FileSystemId: string | undefined;
      try {
        const { FileSystem } = params.BackupId
          ? await fsx.createFileSystemFromBackup({
              ...common,
              BackupId: params.BackupId,
            })
          : await fsx.createFileSystem({
              ...common,
              FileSystemType: params.FileSystemType,
              OntapConfiguration: params.OntapConfiguration && {
                ...params.OntapConfiguration,
                FsxAdminPassword: params.FsxAdminPassword,
              },
            });
        FileSystemId = FileSystem?.FileSystemId;
      } catch (error) {
        throw createError(error);
      }
      if (!FileSystemId) {
        throw new ResourceCreationUnknownError(
          "Create did not return FileSystemId. Check FSx before retrying.",
        );
      }
      return { FileSystemId };
    },

    // The params and members that AWS can't change are left out, or returned as
    // config has them. AWS never returns a password.
    read: async (key, context, params) => {
      const live = await readFileSystem(key);
      checkSettled(live, context);
      const settings = Object.fromEntries(
        SETTINGS.filter((name) => params?.[name] !== undefined).map((name) => [
          name,
          live[name] ?? null,
        ]),
      );
      const name = CONFIGURATIONS[live.FileSystemType];
      return {
        FileSystemId: key.FileSystemId,
        ...settings,
        ...(params?.[name] && {
          [name]: observedConfiguration(name, params[name], live),
        }),
        Tags: tagsOfList(live.Tags, "Key", "Value"),
        ResourceARN: live.ResourceARN,
        VpcId: live.VpcId || undefined,
        DNSName: live.DNSName || undefined,
        MountName: live.LustreConfiguration?.MountName || undefined,
        RootVolumeId: live.OpenZFSConfiguration?.RootVolumeId || undefined,
        Endpoints: live.OntapConfiguration?.Endpoints,
      };
    },

    update: (key, patch, params, _state, context) =>
      updateAndWait(nameOf(key), context, {
        action: "FILE_SYSTEM_UPDATE",
        read: () => readFileSystem(key),
        changing: CHANGING,
        plan: (live) => {
          const request = updateRequest(live, patch, params);
          return (
            request &&
            (() =>
              fSxClient().updateFileSystem({
                ...request,
                FileSystemId: key.FileSystemId,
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
        read: () => readFileSystem(key),
        changing: CHANGING,
        failure,
        plan: async (live) => {
          const SkipFinalBackup = recordedChoice(nameOf(key), state);
          const type = live.FileSystemType;
          if (type === "ONTAP" || type === "OPENZFS") await refuseVolumes(live);
          // AWS makes no last backup of an ONTAP file system. The options of
          // OpenZFS that also delete volumes are never sent.
          const options =
            type === "ONTAP"
              ? {}
              : { [CONFIGURATIONS[type]]: { SkipFinalBackup } };
          return () =>
            fSxClient().deleteFileSystem({
              FileSystemId: key.FileSystemId,
              ClientRequestToken: randomUUID(),
              ...options,
            });
        },
        advice:
          "Remove what still uses it, such as storage virtual machines, S3 access points and data repository tasks. AWS can't make a last backup of a Lustre file system that is linked to S3, or of a scratch one.",
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this FSxFileSystem would delete its files, automatic backups and snapshots.";
      }
      if (!desired) return undefined;
      for (const name of Object.values(CONFIGURATIONS)) {
        const [before, after] = [previous[name], desired[name]];
        const refused =
          refusedChange(name, before, after, UPDATABLE[name]) ??
          (name === "WindowsConfiguration" &&
          ![before, after].some(isUnknownAfterApply)
            ? refusedChange(
                `${name}.${DIRECTORY}`,
                previous.WindowsConfiguration?.[DIRECTORY],
                desired.WindowsConfiguration?.[DIRECTORY],
                UPDATABLE_DIRECTORY,
              )
            : undefined);
        if (refused) return refused;
        if ([before, after].some(isUnknownAfterApply)) continue;
        const days = after?.[RETENTION];
        const recorded = before?.[RETENTION];
        // Without a recorded value, AWS can have any. The update compares the
        // others with the live value, but 0 can only be lower or the same.
        if (typeof recorded === "number" || days === 0) {
          const loss = losesBackups(recorded, days, desired);
          if (loss) return loss;
        }
      }
      for (const name of [...SETTINGS, ...PASSWORDS]) {
        if (previous[name] !== undefined && desired[name] === undefined) {
          return cannotRemove(name);
        }
      }
      const { StorageCapacity: before } = previous;
      const { StorageCapacity: after } = desired;
      return typeof before === "number" &&
        typeof after === "number" &&
        after < before
        ? shrinks(before, after)
        : undefined;
    },

    // A credential is a getter here, and so is a value that deploy doesn't know
    // yet, so neither is read.
    deriveParams: ({ config }) => {
      for (const name of PASSWORDS) refusePlainSecret(config, name);
      const type = knownValue(config, "FileSystemType");
      if (type) checkType(type, config);
      const windows = knownValue(config, "WindowsConfiguration");
      if (type === "WINDOWS" && isPlainObject(windows)) {
        checkDirectory(
          windows as NonNullable<Params["WindowsConfiguration"]>,
          isSet(config, "ActiveDirectoryPassword"),
        );
      }
      return {};
    },
  }),
  {
    reason:
      "Only FsxAdminPassword and ActiveDirectoryPassword take one. AWS shows the other settings to everyone who can read the file system.",
    allowed: [...PASSWORDS],
  },
);

export type FSxFileSystemInstance = InstanceType<typeof FSxFileSystem>;

type Params = FSxFileSystemUpdateParams;
type Live = DescribeFileSystemsOutput["FileSystems"][number];

const CHANGING = ["CREATING", "UPDATING"];

const nameOf = ({ FileSystemId }: FSxFileSystemKey) =>
  `the file system ${FileSystemId}`;

const shrinks = (before: number, after: number) =>
  `StorageCapacity would go from ${before} to ${after} GiB. Deploy only makes a file system larger, because most types can't shrink and a mistake could cost files. ${MAKE_ANOTHER}`;

/**
 * Returns why deploy can't change how long AWS keeps automatic backups, or
 * undefined if it can. AWS doesn't say whether a shorter time deletes the
 * backups that exist, so deploy needs a choice. `before` is undefined if nobody
 * knows the time.
 */
function losesBackups(
  before: unknown,
  after: unknown,
  { DeleteOlderBackups }: Params,
): string | undefined {
  if (typeof after !== "number" || DeleteOlderBackups === true)
    return undefined;
  const current = typeof before === "number" ? before : undefined;
  if (current !== undefined && after >= current) return undefined;
  return `${RETENTION} would go from ${current ?? "an unknown value"} to ${after} days. This can delete automatic backups that exist. Keep the longer time, or set DeleteOlderBackups to true as well if you accept that.`;
}

const failure = (live: Live) =>
  live.FailureDetails?.Message ? `${live.FailureDetails.Message} ` : "";

/** Throws if config sets a param that the type doesn't take. */
function checkType(type: Type, config: object): void {
  const wanted = CONFIGURATIONS[type];
  for (const name of Object.values(CONFIGURATIONS)) {
    const set = isSet(config, name);
    // Lustre has no setting that AWS needs.
    if (set === (name === wanted) || (!set && type === "LUSTRE")) continue;
    throw new Error(
      `A file system of the type ${type} ${set ? "takes no" : "needs"} ${name}.`,
    );
  }
  if (type !== "ONTAP" && isSet(config, "FsxAdminPassword")) {
    throw new Error("Only an ONTAP file system takes FsxAdminPassword.");
  }
  if (type !== "WINDOWS" && isSet(config, "ActiveDirectoryPassword")) {
    throw new Error(
      "Only a Windows file system takes ActiveDirectoryPassword.",
    );
  }
  if (type !== "ONTAP") {
    const { LustreConfiguration, SkipFinalBackup } = {
      LustreConfiguration: knownValue(config as Params, "LustreConfiguration"),
      SkipFinalBackup: knownValue(config as Params, "SkipFinalBackup"),
    };
    if (
      type === "LUSTRE" &&
      SkipFinalBackup === false &&
      isPlainObject(LustreConfiguration) &&
      (LustreConfiguration.ImportPath !== undefined ||
        LustreConfiguration.ExportPath !== undefined)
    ) {
      throw new Error(
        "AWS can't make a last backup of a Lustre file system that is linked to S3. Export the files that you need, and set SkipFinalBackup to true.",
      );
    }
    return;
  }
  if (isSet(config, "BackupId")) {
    throw new Error(
      "AWS can't make an ONTAP file system from a backup. Set the BackupId of an FSxVolume instead.",
    );
  }
  if (knownValue(config as Params, "SkipFinalBackup") === false) {
    throw new Error(
      "AWS can't make a last backup of an ONTAP file system. Set SkipFinalBackup of each FSxVolume to false to keep its files, and SkipFinalBackup of the file system to true.",
    );
  }
}

/** Checks how a Windows file system logs in to your own directory. */
function checkDirectory(
  windows: NonNullable<Params["WindowsConfiguration"]>,
  hasPassword: boolean,
): void {
  const directory = knownValue(windows, DIRECTORY);
  if (!isSet(windows, DIRECTORY)) {
    if (!hasPassword) return;
    throw new Error(
      `ActiveDirectoryPassword needs ${DIRECTORY} with a UserName.`,
    );
  }
  if (isSet(windows, "ActiveDirectoryId")) {
    throw new Error(`Set either ActiveDirectoryId or ${DIRECTORY}.`);
  }
  if (!isPlainObject(directory) || isUnknownAfterApply(directory)) return;
  const secret = isSet(directory, "DomainJoinServiceAccountSecret");
  const user = isSet(directory, "UserName");
  if (user !== hasPassword || user === secret) {
    throw new Error(
      `Set UserName and ActiveDirectoryPassword together, or DomainJoinServiceAccountSecret of ${DIRECTORY} in place of both.`,
    );
  }
}

async function readFileSystem({
  FileSystemId,
}: FSxFileSystemKey): Promise<Live> {
  const { FileSystems } = await readOrMissing(NAME, () =>
    fSxClient().describeFileSystems({ FileSystemIds: [FileSystemId] }),
  );
  const live = FileSystems?.find(
    (fileSystem) => fileSystem.FileSystemId === FileSystemId,
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

function checkSettled(
  live: Live,
  context: Parameters<typeof waitingLong>[1],
): void {
  const fileSystem = nameOf(live);
  if (live.Lifecycle === "FAILED") {
    throw new Error(
      `AWS reports FAILED for ${fileSystem}. ${failure(live)}Fix the cause. Check that the file system holds no files, delete it in AWS and deploy again.`,
    );
  }
  if (live.Lifecycle?.startsWith("MISCONFIGURED")) {
    throw new Error(
      `AWS reports ${live.Lifecycle} for ${fileSystem}. ${failure(live)}Fix the cause in AWS, then deploy again. Don't delete the file system, because it can hold files.`,
    );
  }
  if ([...CHANGING, "DELETING"].includes(live.Lifecycle)) {
    throw waitingLong(`${fileSystem}, which is ${live.Lifecycle}`, context);
  }
}

/** Adds the password to the settings of a Windows file system. */
function windowsRequest(
  params: Params,
): CreateFileSystemInput["WindowsConfiguration"] {
  const windows = params.WindowsConfiguration;
  const directory = windows?.[DIRECTORY];
  if (!directory)
    return windows as CreateFileSystemInput["WindowsConfiguration"];
  return {
    ...windows,
    [DIRECTORY]: { ...directory, Password: params.ActiveDirectoryPassword },
  };
}

/** Returns the live settings in the places where config has them. */
const liveSettings = (name: Configuration, live: Live): object | undefined =>
  name === "LustreConfiguration"
    ? {
        ...live.LustreConfiguration,
        AutoImportPolicy:
          live.LustreConfiguration?.DataRepositoryConfiguration
            ?.AutoImportPolicy,
      }
    : live[name];

/** Returns the live directory, with what can't change as config has it. */
const observedDirectory = (
  wanted: NonNullable<Params["WindowsConfiguration"]>,
  live: Live,
) =>
  observedMembers(
    wanted[DIRECTORY],
    live.WindowsConfiguration?.[DIRECTORY],
    UPDATABLE_DIRECTORY,
  );

function observedConfiguration(
  name: Configuration,
  wanted: object,
  live: Live,
): object {
  const settings = observedMembers(
    wanted,
    liveSettings(name, live),
    UPDATABLE[name],
  )!;
  return DIRECTORY in wanted
    ? { ...settings, [DIRECTORY]: observedDirectory(wanted as never, live) }
    : settings;
}

/** Returns what differs from config, or undefined if nothing does. */
function updateRequest(
  live: Live,
  patch: object,
  params: Params,
): Omit<UpdateFileSystemInput, "FileSystemId"> | undefined {
  const request: Record<string, unknown> = {};
  for (const name of SETTINGS) {
    const wanted = params[name];
    if (!(name in patch) || wanted === undefined || wanted === live[name]) {
      continue;
    }
    request[name] = wanted;
  }
  const size = live.StorageCapacity;
  if (size !== undefined && Number(request.StorageCapacity) < size) {
    throw new Error(shrinks(size, Number(request.StorageCapacity)));
  }

  const name = CONFIGURATIONS[live.FileSystemType];
  const settings: Record<string, unknown> =
    name in patch
      ? changedMembers(
          params[name],
          liveSettings(name, live),
          UPDATABLE[name].filter(
            (member) => member !== DIRECTORY && member !== "RouteTableIds",
          ),
        )
      : {};
  // Someone can have made the time longer since the last deploy.
  const loss = losesBackups(
    live[name]?.[RETENTION],
    settings[RETENTION],
    params,
  );
  if (loss) throw new Error(loss);
  if (name in patch) Object.assign(settings, routeTables(name, params, live));
  if (name === "WindowsConfiguration") {
    const directory = directoryRequest(patch, params, live);
    if (directory) settings[DIRECTORY] = directory;
  }
  if (name === "OntapConfiguration" && params.FsxAdminPassword) {
    settings.FsxAdminPassword = params.FsxAdminPassword;
  }
  if (Object.keys(settings).length > 0) request[name] = settings;
  return Object.keys(request).length > 0 ? request : undefined;
}

/** AWS takes the route tables to add and to remove, and keeps all others. */
function routeTables(name: Configuration, params: Params, live: Live) {
  if (name !== "OntapConfiguration" && name !== "OpenZFSConfiguration") {
    return {};
  }
  const wanted = params[name]?.RouteTableIds;
  if (!wanted) return {};
  const current = live[name]?.RouteTableIds ?? [];
  const added = wanted.filter((id) => !current.includes(id));
  const removed = current.filter((id) => !wanted.includes(id));
  return {
    ...(added.length > 0 && { AddRouteTableIds: added }),
    ...(removed.length > 0 && { RemoveRouteTableIds: removed }),
  };
}

/** An unchanged password isn't in the params, because state doesn't have it. */
function directoryRequest(patch: object, params: Params, live: Live) {
  const windows = params.WindowsConfiguration;
  const wanted = windows?.[DIRECTORY];
  if (!wanted) return undefined;
  const Password = params.ActiveDirectoryPassword;
  const changes =
    "WindowsConfiguration" in patch
      ? changedMembers(
          wanted,
          live.WindowsConfiguration?.[DIRECTORY],
          UPDATABLE_DIRECTORY,
        )
      : {};
  if ("UserName" in changes && Password === undefined) {
    throw new Error(
      "A new UserName needs a new ActiveDirectoryPassword too, because deploy doesn't keep the old one.",
    );
  }
  if (Password !== undefined) {
    return { ...changes, UserName: wanted.UserName, Password };
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

/** Refuses to delete a file system with volumes that AWS didn't make itself. */
async function refuseVolumes(live: Live): Promise<void> {
  const root = live.OpenZFSConfiguration?.RootVolumeId;
  const volumes = (await volumesOf(live.FileSystemId)).filter(
    ({ VolumeId, OntapConfiguration }) =>
      VolumeId !== root && !OntapConfiguration?.StorageVirtualMachineRoot,
  );
  if (volumes.length === 0) return;
  throw new ResourceDeletionRefusedError(
    `The file system ${live.FileSystemId} still has volumes: ${volumes.map(({ VolumeId }) => VolumeId).join(", ")}. Notation never deletes them with the file system. Check that nobody needs them and delete them, then try again.`,
  );
}
