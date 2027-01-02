// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type {
  DescribeDBClustersOutput,
  ModifyDBClusterInput,
} from "@notation/blueprints-aws-neptune";
import type {
  DBClusterNetworkType,
  DBClusterStorageType,
} from "@notation/blueprints-aws-neptune/db-cluster";
import { tagsValue } from "src/resources/tags";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  assertApplied,
  assertDeletable,
  assertDeletion,
  assertTogether,
  changedParams,
  databaseExists,
  deletable,
  deletionFields,
  finalSnapshot,
  fixed,
  logExportRequest,
  lostData,
  onlyManaged,
  readVersion,
  rejectDatabaseChange,
  settled,
  type DeletionParams,
  replacement,
} from "src/resources/utils/database/database";
import { knownError } from "src/resources/utils/database/errors";
import { databaseName } from "src/resources/utils/database/names";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { neptuneClient } from "./client";
import {
  deleteDatabase,
  lowercaseName,
  maintenanceWindow,
  updateDatabase,
  type WithoutRename,
} from "./database";
import { neptuneTags } from "./tags";

const values = (
  await optionalPackage(
    "neptune",
    () => import("@notation/blueprints-aws-neptune/db-cluster"),
  )
).values;

export type NeptuneDBClusterScaling = {
  MinCapacity: number;
  MaxCapacity: number;
};

export type NeptuneDBClusterKey = { DBClusterIdentifier: string };

export type NeptuneDBClusterUpdateParams = DeletionParams & {
  EngineVersion?: string;
  AllowMajorVersionUpgrade?: boolean;
  DBInstanceParameterGroupName?: string;
  DBClusterParameterGroupName?: string;
  Port?: number;
  VpcSecurityGroupIds?: string[];
  NetworkType?: DBClusterNetworkType;
  EnableIAMDatabaseAuthentication?: boolean;
  StorageType?: DBClusterStorageType;
  BackupRetentionPeriod?: number;
  PreferredBackupWindow?: string;
  PreferredMaintenanceWindow?: string;
  CopyTagsToSnapshot?: boolean;
  EnableCloudwatchLogsExports?: string[];
  ServerlessV2ScalingConfiguration?: NeptuneDBClusterScaling;
  Tags?: Tags;
};

export type NeptuneDBClusterCreateParams = NeptuneDBClusterKey &
  NeptuneDBClusterUpdateParams & {
    Engine: "neptune";
    DBSubnetGroupName?: string;
    AvailabilityZones?: string[];
    StorageEncrypted?: boolean;
    KmsKeyId?: string;
    GlobalClusterIdentifier?: string;
  };

export type NeptuneDBClusterReadResult = {
  DBClusterArn: string;
  DbClusterResourceId: string;
  Endpoint: string;
  ReaderEndpoint?: string;
};

export type NeptuneDBClusterSchema = {
  Key: NeptuneDBClusterKey;
  CreateParams: NeptuneDBClusterCreateParams;
  UpdateParams: NeptuneDBClusterUpdateParams;
  ReadResult: NeptuneDBClusterReadResult;
};

/** The client's type leaves out the members of the security groups. */
type LiveCluster = Omit<
  DescribeDBClustersOutput["DBClusters"][number],
  "VpcSecurityGroups"
> & { VpcSecurityGroups?: { VpcSecurityGroupId?: string; Status?: string }[] };

const KIND = "DB cluster";

/** The params that an update sends under their own name. */
const UPDATED = [
  "DBClusterParameterGroupName",
  "Port",
  "VpcSecurityGroupIds",
  "NetworkType",
  "EnableIAMDatabaseAuthentication",
  "StorageType",
  "BackupRetentionPeriod",
  "PreferredBackupWindow",
  "PreferredMaintenanceWindow",
  "CopyTagsToSnapshot",
  "ServerlessV2ScalingConfiguration",
  "DeletionProtection",
];

/** The params that config can stop setting. */
const RESETS = [
  "FinalDBSnapshotIdentifier",
  "SkipFinalSnapshot",
  "AllowMajorVersionUpgrade",
  "DBInstanceParameterGroupName",
  "Tags",
];

const capacity = (min: number) =>
  v.pipe(v.number(), v.minValue(min), v.maxValue(128), v.multipleOf(0.5));

const neptuneDBCluster = resource<NeptuneDBClusterSchema>({
  type: "aws/neptune/NeptuneDBCluster",
  provider: "@notation/aws/resources/neptune",
  deletes: (params) => lostData(params, true),
  requireCreateResult: true,
  readLagsCreate: true,
});

const neptuneDBClusterSchema = neptuneDBCluster.defineSchema({
  /** The name, in lowercase. It is part of the addresses of the cluster. */
  DBClusterIdentifier: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBClusterIdentifier"),
  },
  Engine: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.Engine),
    rejectReplace: fixed("Engine"),
  },
  /**
   * Such as `1.4.5.1`. Neptune can't go back to an earlier version, so a later
   * patch of the same release in Neptune counts as equal. Without it, Neptune
   * chooses. A change interrupts the database.
   */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^\d+(\.\d+)+$/, "Expected a version")),
  },
  /** Must be `true` while `EngineVersion` changes to another major version. */
  AllowMajorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * The DB parameter group that every instance gets when `EngineVersion` changes
   * to another major version.
   */
  DBInstanceParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: lowercaseName,
  },
  DBClusterParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: lowercaseName,
  },
  /** Without it, Neptune uses 8182. */
  Port: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1_150),
      v.maxValue(65_535),
    ),
  },
  /** The subnets, which decide the VPC. The cluster can't move to another one. */
  DBSubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: lowercaseName,
    rejectReplace: fixed("DBSubnetGroupName"),
  },
  VpcSecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.pipe(v.string(), v.startsWith("sg-"))),
      v.minLength(1),
    ),
  },
  AvailabilityZones: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(v.string()), v.minLength(1)),
    rejectReplace: fixed("AvailabilityZones"),
  },
  /** `DUAL` needs a subnet group that supports IPv6. */
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.NetworkType),
  },
  /** Whether requests have to be signed with credentials of IAM. */
  EnableIAMDatabaseAuthentication: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  StorageEncrypted: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    rejectReplace: fixed("StorageEncrypted"),
  },
  /** The KMS key that encrypts the storage. */
  KmsKeyId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("KmsKeyId"),
  },
  /** `iopt1` has a fixed price for I/O, and needs version 1.3.0.0 or later. */
  StorageType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.StorageType),
  },
  /** Days that Neptune keeps automated backups. Without it, Neptune uses 1. */
  BackupRetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(35)),
  },
  /** In UTC, such as `03:00-04:00`. */
  PreferredBackupWindow: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^\d\d:\d\d-\d\d:\d\d$/)),
  },
  /** In UTC, such as `sun:04:30-sun:05:30`. */
  PreferredMaintenanceWindow: {
    propertyType: "param",
    presence: "optional",
    value: maintenanceWindow,
  },
  CopyTagsToSnapshot: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The logs to send to CloudWatch, which are `audit` and `slowquery`. */
  EnableCloudwatchLogsExports: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.pipe(v.string(), v.minLength(1))),
  },
  /** The capacity of each instance whose class is `db.serverless`. */
  ServerlessV2ScalingConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      MinCapacity: capacity(1),
      MaxCapacity: capacity(2.5),
    }),
  },
  /** The global database that the new cluster joins. */
  GlobalClusterIdentifier: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.regex(/^[A-Za-z][0-9A-Za-z-:._]*$/)),
    rejectReplace: fixed("GlobalClusterIdentifier"),
  },
  ...deletionFields,
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  DBClusterArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The ID that stays the same when the cluster gets another name. */
  DbClusterResourceId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The address of the writer. */
  Endpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The address that spreads connections over the readers. */
  ReaderEndpoint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A graph database, which keeps the data for the instances that you declare in
 * it.
 *
 * Create fails when a cluster has the name, and deploy doesn't take it over. A
 * delete takes the final snapshot that the config names. It is refused while
 * `DeletionProtection` is on, and while the cluster has instances or is part of
 * a global database.
 *
 * Follows the blueprint `aws/neptune/db-cluster` at version 1.0.0.
 */
export const NeptuneDBCluster = neptuneDBClusterSchema.defineOperations({
  create: async (params) => {
    const name = params.DBClusterIdentifier;
    if (await findCluster(name)) throw databaseExists(KIND, name);
    const {
      FinalDBSnapshotIdentifier: _snapshot,
      SkipFinalSnapshot: _skip,
      AllowMajorVersionUpgrade: _major,
      DBInstanceParameterGroupName: _group,
      Tags: tags,
      ...settings
    } = params;
    try {
      await neptuneClient().createDBCluster({
        ...settings,
        Tags: tagList(tags, "Key", "Value"),
      });
    } catch (error) {
      const known = knownError(error);
      if (known?.kind === "already exists") {
        throw databaseExists(KIND, name, error);
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // The settings that can't change are left out, because a difference in them
  // would ask for another database.
  read: async ({ DBClusterIdentifier }, context, params) => {
    const live = await requireCluster(DBClusterIdentifier);
    settled(KIND, live.Status, context);
    return {
      DBClusterIdentifier,
      ...onlyManaged(readParams(live, params), params),
      Tags: await neptuneTags.read(live.DBClusterArn),
      DBClusterArn: live.DBClusterArn,
      DbClusterResourceId: live.DbClusterResourceId,
      Endpoint: live.Endpoint,
      ReaderEndpoint: live.ReaderEndpoint,
    } as NeptuneDBClusterReadResult;
  },

  update: async ({ DBClusterIdentifier }, patch, params, state, context) =>
    updateDatabase<LiveCluster, NeptuneDBClusterUpdateParams>({
      kind: KIND,
      recordedId: state.DbClusterResourceId,
      context,
      patch,
      params,
      find: () => requireCluster(DBClusterIdentifier),
      describe: (live) => ({
        name: DBClusterIdentifier,
        id: live.DbClusterResourceId,
        arn: live.DBClusterArn,
        status: live.Status,
      }),
      read: readParams,
      request: (live) => updateRequest(patch, params, live),
      send: (input) =>
        neptuneClient().modifyDBCluster({
          ...input,
          DBClusterIdentifier,
        } satisfies WithoutRename<ModifyDBClusterInput> as ModifyDBClusterInput),
    }),

  delete: async ({ DBClusterIdentifier }, state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(DBClusterIdentifier);
      if (!live) return;
      if (live.Status === "deleting") {
        throw waiting(`Neptune to delete ${DBClusterIdentifier}`, context);
      }
      if (context?.deleting) {
        return assertApplied(KIND, ["its deletion"], context);
      }
      assertDeletable(
        KIND,
        DBClusterIdentifier,
        { protected: live.DeletionProtection, id: live.DbClusterResourceId },
        { ...state, id: state.DbClusterResourceId },
      );
      const members = (live.DBClusterMembers ?? []).map(
        ({ DBInstanceIdentifier }) => DBInstanceIdentifier,
      );
      if (members.length > 0) {
        throw new ResourceDeletionRefusedError(
          `The ${KIND} ${DBClusterIdentifier} still has the instances ${members.join(", ")}. Delete them first.`,
        );
      }
      if (live.GlobalClusterIdentifier) {
        throw new ResourceDeletionRefusedError(
          `The ${KIND} ${DBClusterIdentifier} is part of the global database ${live.GlobalClusterIdentifier}. Remove it from there first.`,
        );
      }
      deletable(KIND, live.Status, context);
      const snapshot = finalSnapshot(KIND, state);
      await deleteDatabase(
        KIND,
        DBClusterIdentifier,
        context,
        () =>
          neptuneClient().deleteDBCluster({ DBClusterIdentifier, ...snapshot }),
        {
          snapshot: state.FinalDBSnapshotIdentifier,
          refused: `Check the state of the ${KIND} in Neptune. Start it first if it is stopped.`,
        },
      );
    }),

  rejectChange: (previous, desired, { replace }) =>
    replace
      ? replacement(KIND)
      : rejectDatabaseChange(KIND, previous, desired, RESETS, {
          EnableCloudwatchLogsExports:
            "Set it to an empty list to export none.",
        }),

  deriveParams: ({ config }) => {
    assertDeletion(KIND, config);
    assertTogether(
      config,
      ["KmsKeyId"],
      "StorageEncrypted",
      (value) => value === true,
    );
    const scaling = config.ServerlessV2ScalingConfiguration;
    if (scaling && scaling.MaxCapacity < scaling.MinCapacity) {
      throw new Error("MaxCapacity must not be less than MinCapacity.");
    }
    return {};
  },
});

export type NeptuneDBClusterInstance = InstanceType<typeof NeptuneDBCluster>;

async function findCluster(
  DBClusterIdentifier: string,
): Promise<LiveCluster | undefined> {
  try {
    const { DBClusters } = await neptuneClient().describeDBClusters({
      DBClusterIdentifier,
    });
    return DBClusters.find(
      (cluster) => cluster.DBClusterIdentifier === DBClusterIdentifier,
    );
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function requireCluster(name: string): Promise<LiveCluster> {
  const cluster = await findCluster(name);
  if (!cluster) throw new ResourceNotFoundError(`The ${KIND} was not found`);
  return cluster;
}

/** Returns the live settings under the names and in the form of the config. */
function readParams(
  live: LiveCluster,
  config: Partial<NeptuneDBClusterCreateParams> | undefined,
) {
  const scaling = live.ServerlessV2ScalingConfiguration;
  const read = {
    EngineVersion:
      live.EngineVersion &&
      readVersion(live.EngineVersion, config?.EngineVersion),
    DBClusterParameterGroupName: live.DBClusterParameterGroup,
    Port: live.Port,
    VpcSecurityGroupIds: live.VpcSecurityGroups?.filter(
      ({ Status }) => Status !== "removing",
    ).map(({ VpcSecurityGroupId }) => VpcSecurityGroupId),
    NetworkType: live.NetworkType,
    EnableIAMDatabaseAuthentication: live.IAMDatabaseAuthenticationEnabled,
    // Neptune returns no storage type for `standard`.
    StorageType: live.StorageType ?? "standard",
    BackupRetentionPeriod: live.BackupRetentionPeriod,
    PreferredBackupWindow: live.PreferredBackupWindow,
    PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
    CopyTagsToSnapshot: live.CopyTagsToSnapshot,
    EnableCloudwatchLogsExports: live.EnabledCloudwatchLogsExports ?? [],
    ServerlessV2ScalingConfiguration: scaling && {
      MinCapacity: scaling.MinCapacity,
      MaxCapacity: scaling.MaxCapacity,
    },
    DeletionProtection: live.DeletionProtection,
  };
  return inConfigOrder(read, config, [
    "VpcSecurityGroupIds",
    "EnableCloudwatchLogsExports",
  ]);
}

function updateRequest(
  patch: NeptuneDBClusterUpdateParams,
  params: NeptuneDBClusterUpdateParams,
  live: LiveCluster,
) {
  const input: Omit<
    WithoutRename<ModifyDBClusterInput>,
    "DBClusterIdentifier"
  > = changedParams(patch, params, UPDATED);
  const sent = Object.keys(input);
  if (
    patch.EngineVersion !== undefined &&
    readParams(live, params).EngineVersion !== patch.EngineVersion
  ) {
    sent.push("EngineVersion");
    input.EngineVersion = patch.EngineVersion;
    input.AllowMajorVersionUpgrade = params.AllowMajorVersionUpgrade;
    if (params.AllowMajorVersionUpgrade) {
      input.DBInstanceParameterGroupName = params.DBInstanceParameterGroupName;
    }
  }
  const logs =
    patch.EnableCloudwatchLogsExports &&
    logExportRequest(
      live.EnabledCloudwatchLogsExports,
      patch.EnableCloudwatchLogsExports,
    );
  if (logs) {
    sent.push("EnableCloudwatchLogsExports");
    input.CloudwatchLogsExportConfiguration = logs;
  }
  return { input, sent };
}
