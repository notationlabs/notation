// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { DescribeDBClustersOutput } from "@notation/blueprints-aws-rds";
import type {
  DBClusterDatabaseInsightsMode,
  DBClusterEngineLifecycleSupport,
  DBClusterNetworkType,
  DBClusterStorageType,
} from "@notation/blueprints-aws-rds/db-cluster";
import { tagsValue } from "src/resources/tags";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { knownError } from "src/resources/utils/database/errors";
import { databaseName } from "src/resources/utils/database/names";
import {
  asOne,
  assertApplied,
  assertDeletable,
  assertDeletion,
  assertSameDatabase,
  assertSet,
  assertTogether,
  assertUnset,
  changedParams,
  databaseExists,
  deletable,
  finalSnapshot,
  fixed,
  logExportRequest,
  notApplied,
  onlyManaged,
  readVersion,
  settled,
  withoutUndefined,
  replacement,
} from "src/resources/utils/database/database";
import { rdsClient } from "./client";
import {
  applyFields,
  assertPassword,
  assertShowsWait,
  deletionFields,
  lostData,
  MOVE,
  passwordFields,
  passwordRequest,
  rejectDatabaseChange,
  RESETS,
  type ApplyParams,
  type DeletionParams,
  type PasswordParams,
} from "./database";
import { writeTags } from "./tags";

const values = (
  await optionalPackage(
    "rds",
    () => import("@notation/blueprints-aws-rds/db-cluster"),
  )
).values;

const ENGINES = [
  "aurora-mysql",
  "aurora-postgresql",
  "mysql",
  "postgres",
] as const;

export type RDSDBClusterScaling = {
  MinCapacity: number;
  MaxCapacity: number;
  SecondsUntilAutoPause?: number;
};

export type RDSDBClusterKey = { DBClusterIdentifier: string };

export type RDSDBClusterUpdateParams = DeletionParams &
  ApplyParams &
  PasswordParams & {
    EngineVersion?: string;
    DBInstanceParameterGroupName?: string;
    EngineLifecycleSupport?: DBClusterEngineLifecycleSupport;
    EnableIAMDatabaseAuthentication?: boolean;
    Port?: number;
    DBSubnetGroupName?: string;
    VpcSecurityGroupIds?: string[];
    NetworkType?: DBClusterNetworkType;
    DBClusterParameterGroupName?: string;
    StorageType?: DBClusterStorageType;
    AllocatedStorage?: number;
    Iops?: number;
    DBClusterInstanceClass?: string;
    BackupRetentionPeriod?: number;
    PreferredBackupWindow?: string;
    PreferredMaintenanceWindow?: string;
    AutoMinorVersionUpgrade?: boolean;
    CopyTagsToSnapshot?: boolean;
    BacktrackWindow?: number;
    EnableCloudwatchLogsExports?: string[];
    MonitoringInterval?: number;
    MonitoringRoleArn?: string;
    DatabaseInsightsMode?: DBClusterDatabaseInsightsMode;
    EnablePerformanceInsights?: boolean;
    PerformanceInsightsKMSKeyId?: string;
    PerformanceInsightsRetentionPeriod?: number;
    ServerlessV2ScalingConfiguration?: RDSDBClusterScaling;
    EnableHttpEndpoint?: boolean;
    Tags?: Tags;
  };

export type RDSDBClusterCreateParams = RDSDBClusterKey &
  RDSDBClusterUpdateParams & {
    Engine: (typeof ENGINES)[number];
    MasterUsername: string;
    DatabaseName?: string;
    CharacterSetName?: string;
    AvailabilityZones?: string[];
    PubliclyAccessible?: boolean;
    StorageEncrypted?: boolean;
    KmsKeyId?: string;
  };

export type RDSDBClusterReadResult = {
  DBClusterArn: string;
  DbClusterResourceId: string;
  Endpoint: string;
  ReaderEndpoint?: string;
  MasterUserSecretArn?: string;
};

export type RDSDBClusterSchema = {
  Key: RDSDBClusterKey;
  CreateParams: RDSDBClusterCreateParams;
  UpdateParams: RDSDBClusterUpdateParams;
  ReadResult: RDSDBClusterReadResult;
};

/** The client's type leaves out the members of these. */
type LiveCluster = Omit<
  DescribeDBClustersOutput["DBClusters"][number],
  | "VpcSecurityGroups"
  | "TagList"
  | "DBClusterMembers"
  | "ServerlessV2ScalingConfiguration"
  | "PendingModifiedValues"
> & {
  VpcSecurityGroups?: { VpcSecurityGroupId?: string; Status?: string }[];
  TagList?: { Key?: string; Value?: string }[];
  DBClusterMembers?: { DBInstanceIdentifier?: string }[];
  ServerlessV2ScalingConfiguration?: Partial<RDSDBClusterScaling>;
  PendingModifiedValues?: Pending;
};

/** The changes that wait. RDS can also return the password, as asterisks. */
type Pending = {
  MasterUserPassword?: string;
  IAMDatabaseAuthenticationEnabled?: boolean;
  EngineVersion?: string;
  BackupRetentionPeriod?: number;
  StorageType?: DBClusterStorageType;
  AllocatedStorage?: number;
  Iops?: number;
};

const KIND = "DB cluster";

/** What only a Multi-AZ cluster has, whose instances RDS makes. */
const MULTI_AZ_ONLY = [
  "DBClusterInstanceClass",
  "AllocatedStorage",
  "Iops",
  "PubliclyAccessible",
  "AutoMinorVersionUpgrade",
  "MonitoringInterval",
  "MonitoringRoleArn",
];

const AURORA_ONLY = [
  "AvailabilityZones",
  "CharacterSetName",
  "NetworkType",
  "BacktrackWindow",
  "ServerlessV2ScalingConfiguration",
  "EnableHttpEndpoint",
  "DBInstanceParameterGroupName",
];

const INSIGHTS = [
  "DatabaseInsightsMode",
  "EnablePerformanceInsights",
  "PerformanceInsightsKMSKeyId",
  "PerformanceInsightsRetentionPeriod",
];

const STORAGE = ["AllocatedStorage", "Iops", "StorageType"];

/** The params that an update sends under their own name. */
const UPDATED = [
  "EngineLifecycleSupport",
  "EnableIAMDatabaseAuthentication",
  "Port",
  "DBSubnetGroupName",
  "VpcSecurityGroupIds",
  "NetworkType",
  "DBClusterParameterGroupName",
  "DBClusterInstanceClass",
  "BackupRetentionPeriod",
  "PreferredBackupWindow",
  "PreferredMaintenanceWindow",
  "AutoMinorVersionUpgrade",
  "CopyTagsToSnapshot",
  "BacktrackWindow",
  "MonitoringInterval",
  "MonitoringRoleArn",
  ...INSIGHTS,
  "ServerlessV2ScalingConfiguration",
  "DeletionProtection",
];

const TOGETHER = [
  asOne(["MonitoringInterval", "MonitoringRoleArn"]),
  asOne(INSIGHTS),
  MOVE,
];

/**
 * The params whose change can wait for the maintenance window without a place
 * in `PendingModifiedValues`. AWS says that most changes of a cluster wait, and
 * the blueprint doesn't say that these start at once.
 */
const HIDDEN_WAIT = [
  "DBSubnetGroupName",
  "NetworkType",
  "DBClusterInstanceClass",
  "EngineLifecycleSupport",
  "AutoMinorVersionUpgrade",
  "BacktrackWindow",
  "MonitoringInterval",
  "MonitoringRoleArn",
  ...INSIGHTS,
];

const isAurora = (params: { Engine?: string }) =>
  Boolean(params.Engine?.startsWith("aurora-"));

const rdsDBCluster = resource<RDSDBClusterSchema>({
  type: "aws/rds/RDSDBCluster",
  provider: "@notation/aws/resources/rds",
  deletes: (params) => lostData(params),
  requireCreateResult: true,
  readLagsCreate: true,
});

const capacity = v.pipe(v.number(), v.minValue(0), v.multipleOf(0.5));

const rdsDBClusterSchema = rdsDBCluster.defineSchema({
  /** The name, in lowercase. It is part of the addresses of the cluster. */
  DBClusterIdentifier: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBClusterIdentifier"),
  },
  /**
   * An Aurora engine, or `mysql` or `postgres` for a Multi-AZ cluster. RDS
   * makes the three instances of a Multi-AZ cluster. An Aurora cluster starts
   * without one, so declare an `RDSDBInstance` in it.
   */
  Engine: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(ENGINES),
    rejectReplace: fixed("Engine"),
  },
  /**
   * Such as `17.4` or `8.0.mysql_aurora.3.08.0`. RDS can't go back to an
   * earlier version, so a later minor version in RDS counts as equal. Without
   * it, RDS chooses.
   */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * The DB parameter group that the instances of an Aurora cluster get when
   * `EngineVersion` changes to another major version.
   */
  DBInstanceParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  EngineLifecycleSupport: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.EngineLifecycleSupport),
  },
  /** The name of the first database. */
  DatabaseName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    rejectReplace: fixed("DatabaseName"),
  },
  CharacterSetName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("CharacterSetName"),
  },
  MasterUsername: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("MasterUsername"),
  },
  ...passwordFields,
  EnableIAMDatabaseAuthentication: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** A change restarts every instance at once. */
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
  /** Another group can move the cluster to another VPC, with an outage. */
  DBSubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^[^A-Z]+$/, "Expected lowercase")),
  },
  VpcSecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.pipe(v.string(), v.startsWith("sg-"))),
  },
  /** Aurora keeps the data in three zones, and adds zones if there are fewer. */
  AvailabilityZones: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(3)),
    rejectReplace: fixed("AvailabilityZones"),
  },
  /**
   * Only for a Multi-AZ cluster. AWS's own default is `true` in some VPCs, so
   * deploy sends `false` without it.
   */
  PubliclyAccessible: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    rejectReplace: fixed("PubliclyAccessible"),
  },
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.NetworkType),
  },
  /** The values of another group only apply after you reboot the instances. */
  DBClusterParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^[^A-Z]+$/, "Expected lowercase")),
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
  /**
   * `aurora` or `aurora-iopt1` for Aurora, and `gp3`, `io1` or `io2` for a
   * Multi-AZ cluster.
   */
  StorageType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.StorageType),
  },
  /** The GiB of each instance of a Multi-AZ cluster. It can only grow. */
  AllocatedStorage: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  Iops: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /** The class of the instances of a Multi-AZ cluster. */
  DBClusterInstanceClass: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.startsWith("db.")),
  },
  /** Days that RDS keeps automated backups, which a cluster always has. */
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
    value: v.pipe(
      v.string(),
      v.regex(/^[a-z]{3}:\d\d:\d\d-[a-z]{3}:\d\d:\d\d$/),
    ),
  },
  /** Only for a Multi-AZ cluster. For Aurora, set it on each instance. */
  AutoMinorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  CopyTagsToSnapshot: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * Seconds that an Aurora MySQL cluster can go back. Only a cluster that was
   * created with a value above 0 can change it.
   */
  BacktrackWindow: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(259_200)),
  },
  /** The logs to send to CloudWatch, such as `postgresql`. */
  EnableCloudwatchLogsExports: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.pipe(v.string(), v.minLength(1))),
  },
  /** Only for a Multi-AZ cluster. For Aurora, set it on each instance. */
  MonitoringInterval: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist([0, 1, 5, 10, 15, 30, 60]),
  },
  MonitoringRoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.startsWith("arn:")),
  },
  DatabaseInsightsMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.DatabaseInsightsMode),
  },
  EnablePerformanceInsights: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The ARN of a KMS key, because that is the form that RDS returns. */
  PerformanceInsightsKMSKeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(/^arn:.+:key\/.+$/, "Expected the ARN of a KMS key"),
    ),
  },
  PerformanceInsightsRetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /** The capacity of the instances whose class is `db.serverless`. */
  ServerlessV2ScalingConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      MinCapacity: capacity,
      MaxCapacity: capacity,
      SecondsUntilAutoPause: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(1)),
      ),
    }),
  },
  /** Whether the RDS Data API can reach an Aurora cluster. */
  EnableHttpEndpoint: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  ...deletionFields,
  ...applyFields,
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
  /** The ARN of the secret, when RDS keeps the password. */
  MasterUserSecretArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * An Aurora cluster, which keeps the data for the instances that you declare in
 * it, or a Multi-AZ cluster of three instances, which RDS makes itself.
 *
 * Create fails when a cluster has the name, and deploy doesn't take it over. A
 * delete takes the final snapshot that the config names. It is refused while
 * `DeletionProtection` is on, and while an Aurora cluster has instances or is
 * part of a global database.
 *
 * Follows the blueprint `aws/rds/db-cluster` at version 1.2.0.
 */
export const RDSDBCluster = rdsDBClusterSchema.defineOperations({
  create: async (params) => {
    const name = params.DBClusterIdentifier;
    if (await findCluster(name)) throw databaseExists(KIND, name);
    const {
      FinalDBSnapshotIdentifier: _snapshot,
      SkipFinalSnapshot: _skip,
      DeleteAutomatedBackups: _backups,
      ApplyImmediately: _immediately,
      AllowMajorVersionUpgrade: _major,
      DBInstanceParameterGroupName: _group,
      Tags: tags,
      ...settings
    } = params;
    const rds = rdsClient();
    try {
      await rds.createDBCluster({
        ...settings,
        PubliclyAccessible: isAurora(params)
          ? undefined
          : (params.PubliclyAccessible ?? false),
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
  // would replace the database.
  read: async ({ DBClusterIdentifier }, context, params) => {
    const live = await requireCluster(DBClusterIdentifier);
    settled(KIND, live.Status, context);
    return {
      DBClusterIdentifier,
      ...onlyManaged(readParams(live, params), params),
      Tags: tagsOfList(live.TagList, "Key", "Value"),
      DBClusterArn: live.DBClusterArn,
      DbClusterResourceId: live.DbClusterResourceId,
      Endpoint: live.Endpoint,
      ReaderEndpoint: live.ReaderEndpoint,
      MasterUserSecretArn: live.MasterUserSecret?.SecretArn,
    } as RDSDBClusterReadResult;
  },

  update: async ({ DBClusterIdentifier }, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await requireCluster(DBClusterIdentifier);
      assertSameDatabase(
        KIND,
        DBClusterIdentifier,
        live.DbClusterResourceId,
        state.DbClusterResourceId,
      );
      settled(KIND, live.Status, context);
      const wanted = { ...params, ...withoutUndefined(patch) };
      const rds = rdsClient();

      if (!Array.isArray(context?.sent)) {
        const { EnableCloudwatchLogsExports, ...request } = updateRequest(
          patch,
          params,
          live,
        );
        assertShowsWait(
          KIND,
          HIDDEN_WAIT,
          request,
          wanted,
          readParams(live, wanted),
        );
        const sent = Object.keys(request);
        const logs =
          EnableCloudwatchLogsExports &&
          logExportRequest(
            live.EnabledCloudwatchLogsExports,
            EnableCloudwatchLogsExports,
          );
        if (logs) sent.push("EnableCloudwatchLogsExports");
        const http = patch.EnableHttpEndpoint;
        if (http !== undefined && http !== Boolean(live.HttpEndpointEnabled)) {
          // ModifyDBCluster only changes this for Aurora Serverless v1.
          const input = { ResourceArn: live.DBClusterArn };
          try {
            await (http
              ? rds.enableHttpEndpoint(input)
              : rds.disableHttpEndpoint(input));
          } catch (error) {
            throw mapToStandardError(error, { known: knownError(error) });
          }
        }
        if (sent.length > 0) {
          try {
            await rds.modifyDBCluster({
              ...request,
              DBClusterIdentifier,
              CloudwatchLogsExportConfiguration: logs,
              ...(request.EngineVersion && {
                AllowMajorVersionUpgrade: params.AllowMajorVersionUpgrade,
                DBInstanceParameterGroupName: params.AllowMajorVersionUpgrade
                  ? params.DBInstanceParameterGroupName
                  : undefined,
              }),
              ApplyImmediately: wanted.ApplyImmediately ?? true,
            });
          } catch (error) {
            throw mapToStandardError(error, {
              known: knownError(error),
            });
          }
          throw waiting(`the change of ${sent.join(", ")}`, context, { sent });
        }
      } else {
        const waitsFor = notApplied(
          context.sent as string[],
          wanted,
          readParams(live, wanted),
        );
        if (live.PendingModifiedValues?.MasterUserPassword) {
          waitsFor.push("MasterUserPassword");
        }
        assertApplied(KIND, waitsFor, context);
      }
      if ("Tags" in patch) {
        await writeTags(live.DBClusterArn, wanted.Tags ?? {});
      }
    }),

  delete: async ({ DBClusterIdentifier }, state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(DBClusterIdentifier);
      if (!live) return;
      if (live.Status === "deleting") {
        throw waiting(`RDS to delete ${DBClusterIdentifier}`, context);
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
      if (live.Engine.startsWith("aurora") && members.length > 0) {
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
      const rds = rdsClient();
      const request = {
        DBClusterIdentifier,
        ...finalSnapshot(KIND, state),
        DeleteAutomatedBackups: state.DeleteAutomatedBackups,
      };
      try {
        await rds.deleteDBCluster(request);
      } catch (error) {
        const known = knownError(error);
        const { message } = error as Error;
        if (known?.kind === "not found") return;
        if (known?.kind === "already exists") {
          throw new ResourceDeletionRefusedError(
            `${message} A snapshot named ${state.FinalDBSnapshotIdentifier} already exists, so RDS deleted nothing. Set FinalDBSnapshotIdentifier to a new name and deploy, and then delete the ${KIND}.`,
            { cause: error },
          );
        }
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `${message} RDS deleted nothing. Check the state of the ${KIND} in RDS.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      throw waiting(`RDS to delete ${DBClusterIdentifier}`, context, {
        deleting: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) return replacement(KIND);
    const rejected = rejectDatabaseChange(
      KIND,
      previous,
      desired,
      [
        ...RESETS,
        "DBInstanceParameterGroupName",
        "MonitoringRoleArn",
        ...(desired?.EnablePerformanceInsights === false ? INSIGHTS : []),
      ],
      {
        EnableCloudwatchLogsExports: "Set it to an empty list to export none.",
      },
    );
    if (rejected || !desired) return rejected;
    if (
      previous.AllocatedStorage !== undefined &&
      typeof desired.AllocatedStorage === "number" &&
      desired.AllocatedStorage < previous.AllocatedStorage
    ) {
      return `RDS can't reduce AllocatedStorage from ${previous.AllocatedStorage} GiB. To get a smaller database, declare one with another ID and name, and move the data to it.`;
    }
    if (
      !previous.BacktrackWindow &&
      typeof desired.BacktrackWindow === "number" &&
      desired.BacktrackWindow > 0
    ) {
      return "RDS can only change BacktrackWindow of a cluster that was created with it.";
    }
    const moved = (["Port", "DBSubnetGroupName"] as const).find(
      (name) =>
        desired[name] !== previous[name] && !isUnknownAfterApply(desired[name]),
    );
    if (moved && !isAurora(desired)) {
      return `RDS can only change ${moved} of an Aurora cluster, and not of a Multi-AZ cluster.`;
    }
    return undefined;
  },

  deriveParams: ({ config }) => {
    if (isAurora(config)) {
      assertUnset(
        config,
        MULTI_AZ_ONLY,
        "An Aurora cluster doesn't have this. Look for it on its instances.",
      );
    } else {
      assertUnset(
        config,
        AURORA_ONLY,
        "Only an Aurora cluster has this, and not a Multi-AZ cluster.",
      );
      assertSet(
        config,
        ["DBClusterInstanceClass", "AllocatedStorage", "StorageType", "Iops"],
        "A Multi-AZ cluster",
      );
      if ((config.DBClusterIdentifier?.length ?? 0) > 52) {
        throw new Error(
          "The DBClusterIdentifier of a Multi-AZ cluster can have 52 characters.",
        );
      }
    }
    if (
      config.StorageType &&
      config.StorageType.startsWith("aurora") !== isAurora(config)
    ) {
      throw new Error(
        `A cluster with the Engine ${config.Engine} can't have the StorageType ${config.StorageType}.`,
      );
    }
    const scaling = config.ServerlessV2ScalingConfiguration;
    if (scaling && scaling.MaxCapacity < Math.max(scaling.MinCapacity, 1)) {
      throw new Error(
        "MaxCapacity must be at least 1, and not less than MinCapacity.",
      );
    }
    if (scaling?.SecondsUntilAutoPause && scaling.MinCapacity !== 0) {
      throw new Error(
        "SecondsUntilAutoPause needs a MinCapacity of 0. RDS drops it otherwise.",
      );
    }
    assertPassword(KIND, config);
    assertDeletion(KIND, config);
    const on = (value: unknown) => value === true;
    const positive = (value: unknown) => Number(value) > 0;
    assertTogether(config, ["KmsKeyId"], "StorageEncrypted", on);
    assertTogether(
      config,
      ["MonitoringRoleArn"],
      "MonitoringInterval",
      positive,
    );
    if (positive(config.MonitoringInterval)) {
      assertSet(config, ["MonitoringRoleArn"], "MonitoringInterval");
    }
    assertTogether(
      config,
      ["PerformanceInsightsKMSKeyId", "PerformanceInsightsRetentionPeriod"],
      "EnablePerformanceInsights",
      on,
    );
    return {};
  },
});

export type RDSDBClusterInstance = InstanceType<typeof RDSDBCluster>;

async function findCluster(
  DBClusterIdentifier: string,
): Promise<LiveCluster | undefined> {
  const rds = rdsClient();
  try {
    const { DBClusters } = await rds.describeDBClusters({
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

/**
 * Returns the live settings under the names and in the form of the config.
 * When changes wait for the maintenance window on purpose, a change that waits
 * counts as made.
 */
function readParams(
  cluster: LiveCluster,
  config: Partial<RDSDBClusterCreateParams> | undefined,
) {
  const live = {
    ...cluster,
    ...(config?.ApplyImmediately === false && cluster.PendingModifiedValues),
  };
  const storage = live.AllocatedStorage;
  const scaling = live.ServerlessV2ScalingConfiguration;
  const read = {
    EngineVersion:
      live.EngineVersion &&
      readVersion(live.EngineVersion, config?.EngineVersion),
    EngineLifecycleSupport: live.EngineLifecycleSupport,
    ManageMasterUserPassword: Boolean(live.MasterUserSecret?.SecretArn),
    EnableIAMDatabaseAuthentication: live.IAMDatabaseAuthenticationEnabled,
    Port: live.Port,
    DBSubnetGroupName: live.DBSubnetGroup,
    VpcSecurityGroupIds: live.VpcSecurityGroups?.filter(
      ({ Status }) => Status !== "removing",
    ).map(({ VpcSecurityGroupId }) => VpcSecurityGroupId),
    NetworkType: live.NetworkType,
    DBClusterParameterGroupName: live.DBClusterParameterGroup,
    // RDS returns no storage type for `aurora`.
    StorageType:
      live.StorageType ??
      (live.Engine.startsWith("aurora") ? "aurora" : undefined),
    AllocatedStorage:
      config?.AllocatedStorage !== undefined &&
      storage !== undefined &&
      storage >= config.AllocatedStorage
        ? config.AllocatedStorage
        : storage,
    Iops: live.Iops,
    DBClusterInstanceClass: live.DBClusterInstanceClass,
    BackupRetentionPeriod: live.BackupRetentionPeriod,
    PreferredBackupWindow: live.PreferredBackupWindow,
    PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
    AutoMinorVersionUpgrade: live.AutoMinorVersionUpgrade,
    CopyTagsToSnapshot: live.CopyTagsToSnapshot,
    BacktrackWindow: live.BacktrackWindow ?? 0,
    EnableCloudwatchLogsExports: live.EnabledCloudwatchLogsExports ?? [],
    MonitoringInterval: live.MonitoringInterval,
    MonitoringRoleArn: live.MonitoringRoleArn,
    DatabaseInsightsMode: live.DatabaseInsightsMode,
    EnablePerformanceInsights: live.PerformanceInsightsEnabled,
    PerformanceInsightsKMSKeyId: live.PerformanceInsightsKMSKeyId,
    PerformanceInsightsRetentionPeriod: live.PerformanceInsightsRetentionPeriod,
    // RDS can add a default for a member that the config leaves out.
    ServerlessV2ScalingConfiguration: scaling && {
      MinCapacity: scaling.MinCapacity,
      MaxCapacity: scaling.MaxCapacity,
      ...(config?.ServerlessV2ScalingConfiguration?.SecondsUntilAutoPause !==
        undefined && {
        SecondsUntilAutoPause: scaling.SecondsUntilAutoPause,
      }),
    },
    EnableHttpEndpoint: Boolean(live.HttpEndpointEnabled),
    DeletionProtection: live.DeletionProtection,
  };
  return inConfigOrder(read, config, [
    "VpcSecurityGroupIds",
    "EnableCloudwatchLogsExports",
  ]);
}

type UpdateRequest = Partial<
  Omit<
    RDSDBClusterUpdateParams,
    | keyof ApplyParams
    | "Tags"
    | "EnableHttpEndpoint"
    | "DBInstanceParameterGroupName"
  >
>;

function updateRequest(
  patch: RDSDBClusterUpdateParams,
  params: RDSDBClusterUpdateParams,
  live: LiveCluster,
): UpdateRequest {
  const request: UpdateRequest = changedParams(
    patch,
    params,
    UPDATED,
    TOGETHER,
  );
  Object.assign(
    request,
    withoutUndefined(
      passwordRequest(patch, params, Boolean(live.MasterUserSecret?.SecretArn)),
    ),
  );
  if (patch.EnableCloudwatchLogsExports) {
    request.EnableCloudwatchLogsExports = patch.EnableCloudwatchLogsExports;
  }

  const current = readParams(live, params);
  const pending = live.PendingModifiedValues;
  if (
    patch.EngineVersion !== undefined &&
    (current.EngineVersion !== patch.EngineVersion || pending?.EngineVersion)
  ) {
    request.EngineVersion = patch.EngineVersion;
  }

  const storage = changedParams(patch, params, STORAGE);
  if (
    current.AllocatedStorage === patch.AllocatedStorage &&
    !pending?.AllocatedStorage
  ) {
    delete storage.AllocatedStorage;
  }
  if (Object.keys(storage).length > 0) {
    Object.assign(
      request,
      storage,
      // RDS checks the size and the IOPS of a Multi-AZ cluster as one.
      params.AllocatedStorage !== undefined && {
        AllocatedStorage: Math.max(
          live.AllocatedStorage ?? 0,
          params.AllocatedStorage,
        ),
        Iops: params.Iops,
      },
    );
  }
  return request;
}
