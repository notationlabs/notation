// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { DescribeDBInstancesOutput } from "@notation/blueprints-aws-rds";
import type { DBInstanceDatabaseInsightsMode } from "@notation/blueprints-aws-rds/db-instance";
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
  isSet,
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
    () => import("@notation/blueprints-aws-rds/db-instance"),
  )
).values;

const ENGINES = [
  "mysql",
  "postgres",
  "aurora-mysql",
  "aurora-postgresql",
] as const;

export type RDSDBInstanceKey = { DBInstanceIdentifier: string };

export type RDSDBInstanceUpdateParams = DeletionParams &
  ApplyParams &
  PasswordParams & {
    DBInstanceClass: string;
    EngineVersion?: string;
    EngineLifecycleSupport?:
      | "open-source-rds-extended-support"
      | "open-source-rds-extended-support-disabled";
    AllocatedStorage?: number;
    MaxAllocatedStorage?: number;
    StorageType?: "gp2" | "gp3" | "io1" | "io2";
    Iops?: number;
    StorageThroughput?: number;
    Port?: number;
    VpcSecurityGroupIds?: string[];
    DBSubnetGroupName?: string;
    PubliclyAccessible?: boolean;
    NetworkType?: "IPV4" | "DUAL";
    MultiAZ?: boolean;
    DBParameterGroupName?: string;
    OptionGroupName?: string;
    BackupRetentionPeriod?: number;
    PreferredBackupWindow?: string;
    PreferredMaintenanceWindow?: string;
    CopyTagsToSnapshot?: boolean;
    AutoMinorVersionUpgrade?: boolean;
    CACertificateIdentifier?: string;
    EnableIAMDatabaseAuthentication?: boolean;
    MonitoringInterval?: number;
    MonitoringRoleArn?: string;
    DatabaseInsightsMode?: DBInstanceDatabaseInsightsMode;
    EnablePerformanceInsights?: boolean;
    PerformanceInsightsKMSKeyId?: string;
    PerformanceInsightsRetentionPeriod?: number;
    EnableCloudwatchLogsExports?: string[];
    PromotionTier?: number;
    Tags?: Tags;
  };

export type RDSDBInstanceCreateParams = RDSDBInstanceKey &
  RDSDBInstanceUpdateParams & {
    Engine: (typeof ENGINES)[number];
    DBClusterIdentifier?: string;
    StorageEncrypted?: boolean;
    KmsKeyId?: string;
    DBName?: string;
    MasterUsername?: string;
    AvailabilityZone?: string;
  };

export type RDSDBInstanceReadResult = {
  DBInstanceArn: string;
  DbiResourceId: string;
  Endpoint: { Address: string; Port: number; HostedZoneId?: string };
  MasterUserSecretArn?: string;
};

export type RDSDBInstanceSchema = {
  Key: RDSDBInstanceKey;
  CreateParams: RDSDBInstanceCreateParams;
  UpdateParams: RDSDBInstanceUpdateParams;
  ReadResult: RDSDBInstanceReadResult;
};

type LiveInstance = DescribeDBInstancesOutput["DBInstances"][number];

/** The changes that wait. RDS can also return the password, as asterisks. */
type Pending = Partial<
  Pick<
    LiveInstance,
    | "DBInstanceClass"
    | "AllocatedStorage"
    | "BackupRetentionPeriod"
    | "MultiAZ"
    | "EngineVersion"
    | "Iops"
    | "StorageThroughput"
    | "StorageType"
    | "CACertificateIdentifier"
    | "IAMDatabaseAuthenticationEnabled"
  >
> & { Port?: number; DBSubnetGroupName?: string; MasterUserPassword?: string };

const KIND = "DB instance";

/** What an Aurora cluster decides for its instances. */
const OF_CLUSTER = [
  "EngineVersion",
  "EngineLifecycleSupport",
  "AllocatedStorage",
  "MaxAllocatedStorage",
  "StorageType",
  "Iops",
  "StorageThroughput",
  "StorageEncrypted",
  "KmsKeyId",
  "DBName",
  "MasterUsername",
  "MasterUserPassword",
  "ManageMasterUserPassword",
  "MasterUserSecretKmsKeyId",
  "Port",
  "VpcSecurityGroupIds",
  "NetworkType",
  "MultiAZ",
  "OptionGroupName",
  "BackupRetentionPeriod",
  "PreferredBackupWindow",
  "CopyTagsToSnapshot",
  "EnableIAMDatabaseAuthentication",
  "EnableCloudwatchLogsExports",
  "DeletionProtection",
  "FinalDBSnapshotIdentifier",
  "SkipFinalSnapshot",
  "DeleteAutomatedBackups",
  "AllowMajorVersionUpgrade",
];

const INSIGHTS = [
  "DatabaseInsightsMode",
  "EnablePerformanceInsights",
  "PerformanceInsightsKMSKeyId",
  "PerformanceInsightsRetentionPeriod",
];

const STORAGE = [
  "AllocatedStorage",
  "Iops",
  "StorageThroughput",
  "StorageType",
];

/** The params that an update sends under their own name. */
const UPDATED = [
  "DBInstanceClass",
  "EngineLifecycleSupport",
  "MaxAllocatedStorage",
  "VpcSecurityGroupIds",
  "DBSubnetGroupName",
  "PubliclyAccessible",
  "NetworkType",
  "MultiAZ",
  "DBParameterGroupName",
  "OptionGroupName",
  "BackupRetentionPeriod",
  "PreferredBackupWindow",
  "PreferredMaintenanceWindow",
  "CopyTagsToSnapshot",
  "AutoMinorVersionUpgrade",
  "CACertificateIdentifier",
  "EnableIAMDatabaseAuthentication",
  "MonitoringInterval",
  "MonitoringRoleArn",
  ...INSIGHTS,
  "PromotionTier",
  "DeletionProtection",
];

const TOGETHER = [
  asOne(["MonitoringInterval", "MonitoringRoleArn"]),
  asOne(INSIGHTS),
  MOVE,
];

const rdsDBInstance = resource<RDSDBInstanceSchema>({
  type: "aws/rds/RDSDBInstance",
  provider: "@notation/aws/resources/rds",
  // The data of an Aurora instance belongs to its cluster.
  deletes: (params) => (params.DBClusterIdentifier ? false : lostData(params)),
  requireCreateResult: true,
  readLagsCreate: true,
});

const rdsDBInstanceSchema = rdsDBInstance.defineSchema({
  /** The name, in lowercase. It is part of the address of the instance. */
  DBInstanceIdentifier: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBInstanceIdentifier"),
  },
  /** Such as `db.t4g.micro`. */
  DBInstanceClass: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.startsWith("db.")),
  },
  Engine: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(ENGINES),
    rejectReplace: fixed("Engine"),
  },
  /**
   * Such as `17` or `17.2`. RDS can't go back to an earlier version, so a
   * later minor version in RDS counts as equal. Without it, RDS chooses.
   */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  EngineLifecycleSupport: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist([
      "open-source-rds-extended-support",
      "open-source-rds-extended-support-disabled",
    ]),
  },
  /** The Aurora cluster of the instance, which decides most of its settings. */
  DBClusterIdentifier: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBClusterIdentifier"),
  },
  /** The storage in GiB. It can only grow. More storage in RDS counts as equal. */
  AllocatedStorage: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /**
   * The size in GiB that RDS can grow the storage to. The value of
   * `AllocatedStorage` turns that off.
   */
  MaxAllocatedStorage: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  StorageType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["gp2", "gp3", "io1", "io2"]),
  },
  Iops: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /** In MiB a second, for `gp3`. */
  StorageThroughput: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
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
  /** The name of the first database. */
  DBName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    rejectReplace: fixed("DBName"),
  },
  MasterUsername: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("MasterUsername"),
  },
  ...passwordFields,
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
  VpcSecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.pipe(v.string(), v.startsWith("sg-"))),
  },
  /** Another group can move the instance to another VPC, with an outage. */
  DBSubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^[^A-Z]+$/, "Expected lowercase")),
  },
  /** AWS's own default is `true` in some VPCs, so deploy always sends this. */
  PubliclyAccessible: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["IPV4", "DUAL"]),
  },
  AvailabilityZone: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("AvailabilityZone"),
  },
  MultiAZ: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The values of another group only apply after you reboot the instance. */
  DBParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^[^A-Z]+$/, "Expected lowercase")),
  },
  OptionGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(/^[^A-Z]+$/, "Expected lowercase")),
  },
  /** Days that RDS keeps automated backups. `0` turns them off and deletes them. */
  BackupRetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(35)),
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
  CopyTagsToSnapshot: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  AutoMinorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  CACertificateIdentifier: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  EnableIAMDatabaseAuthentication: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Seconds between the metrics of Enhanced Monitoring. `0` turns it off. */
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
  /** The logs to send to CloudWatch, such as `postgresql`. */
  EnableCloudwatchLogsExports: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.pipe(v.string(), v.minLength(1))),
  },
  /** The order in which Aurora chooses a new writer. `0` comes first. */
  PromotionTier: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(15)),
  },
  ...deletionFields,
  ...applyFields,
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  DBInstanceArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The ID that stays the same when the instance gets another name. */
  DbiResourceId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  Endpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.object({
      Address: v.string(),
      Port: v.number(),
      HostedZoneId: v.optional(v.string()),
    }),
  },
  /** The ARN of the secret, when RDS keeps the password. */
  MasterUserSecretArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A database on one instance, with a standby in another Availability Zone if
 * you choose, or an instance of an Aurora cluster.
 *
 * Create fails when an instance has the name, and deploy doesn't take it over.
 * A delete takes the final snapshot that the config names, and is refused while
 * `DeletionProtection` is on.
 *
 * Follows the blueprint `aws/rds/db-instance` at version 2.1.0.
 */
export const RDSDBInstance = rdsDBInstanceSchema.defineOperations({
  create: async (params) => {
    const name = params.DBInstanceIdentifier;
    if (await findInstance(name)) throw databaseExists(KIND, name);
    const {
      FinalDBSnapshotIdentifier: _snapshot,
      SkipFinalSnapshot: _skip,
      DeleteAutomatedBackups: _backups,
      ApplyImmediately: _immediately,
      AllowMajorVersionUpgrade: _major,
      Tags: tags,
      ...settings
    } = params;
    const rds = rdsClient();
    try {
      await rds.createDBInstance({
        ...settings,
        PubliclyAccessible: params.PubliclyAccessible ?? false,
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
  read: async ({ DBInstanceIdentifier }, context, params) => {
    const live = await requireInstance(DBInstanceIdentifier);
    settled(KIND, live.DBInstanceStatus, context);
    return {
      DBInstanceIdentifier,
      ...onlyManaged(readParams(live, params), params, ["PubliclyAccessible"]),
      Tags: tagsOfList(live.TagList, "Key", "Value"),
      DBInstanceArn: live.DBInstanceArn,
      DbiResourceId: live.DbiResourceId,
      Endpoint: live.Endpoint && {
        Address: live.Endpoint.Address,
        Port: portOf(live),
        HostedZoneId: live.Endpoint.HostedZoneId,
      },
      MasterUserSecretArn: live.MasterUserSecret?.SecretArn,
    } as RDSDBInstanceReadResult;
  },

  update: async ({ DBInstanceIdentifier }, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await requireInstance(DBInstanceIdentifier);
      assertSameDatabase(
        KIND,
        DBInstanceIdentifier,
        live.DbiResourceId,
        state.DbiResourceId,
      );
      settled(KIND, live.DBInstanceStatus, context);
      const wanted = { ...params, ...withoutUndefined(patch) };

      if (!Array.isArray(context?.sent)) {
        const { Port, EnableCloudwatchLogsExports, ...request } = updateRequest(
          patch,
          params,
          live,
        );
        assertShowsWait(
          KIND,
          // RDS lists a subnet group that waits, but not the security groups
          // that wait with it.
          "DBSubnetGroupName" in request
            ? ["NetworkType", "VpcSecurityGroupIds"]
            : ["NetworkType"],
          request,
          wanted,
          readParams(live, wanted),
        );
        const sent = Object.keys(request);
        if (Port !== undefined) sent.push("Port");
        const logs =
          EnableCloudwatchLogsExports &&
          logExportRequest(
            live.EnabledCloudwatchLogsExports,
            EnableCloudwatchLogsExports,
          );
        if (logs) sent.push("EnableCloudwatchLogsExports");
        if (sent.length > 0) {
          const rds = rdsClient();
          try {
            await rds.modifyDBInstance({
              ...request,
              DBInstanceIdentifier,
              DBPortNumber: Port,
              CloudwatchLogsExportConfiguration: logs,
              AllowMajorVersionUpgrade: request.EngineVersion
                ? params.AllowMajorVersionUpgrade
                : undefined,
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
        const sent = context.sent as string[];
        const waitsFor = notApplied(sent, wanted, readParams(live, wanted));
        if (pendingOf(live).MasterUserPassword) {
          waitsFor.push("MasterUserPassword");
        }
        assertApplied(KIND, waitsFor, context);
      }
      if ("Tags" in patch) {
        await writeTags(live.DBInstanceArn, wanted.Tags ?? {});
      }
    }),

  delete: async ({ DBInstanceIdentifier }, state, context) =>
    keepContext(context, async () => {
      const live = await findInstance(DBInstanceIdentifier);
      if (!live) return;
      if (live.DBInstanceStatus === "deleting") {
        throw waiting(`RDS to delete ${DBInstanceIdentifier}`, context);
      }
      if (context?.deleting) {
        return assertApplied(KIND, ["its deletion"], context);
      }
      assertDeletable(
        KIND,
        DBInstanceIdentifier,
        { protected: live.DeletionProtection, id: live.DbiResourceId },
        { ...state, id: state.DbiResourceId },
      );
      deletable(KIND, live.DBInstanceStatus, context);
      // The data of an Aurora instance stays in its cluster, so it has no
      // snapshot of its own.
      const ofCluster = state.DBClusterIdentifier && live.DBClusterIdentifier;
      const rds = rdsClient();
      const request = {
        DBInstanceIdentifier,
        ...(ofCluster
          ? { SkipFinalSnapshot: true }
          : {
              ...finalSnapshot(KIND, state),
              DeleteAutomatedBackups: state.DeleteAutomatedBackups,
            }),
      };
      try {
        await rds.deleteDBInstance(request);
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
            `${message} RDS deleted nothing. It can't take a final snapshot of an instance that failed or that has no network, and deploy can't change such an instance. If nobody needs its data, delete the instance in RDS without a final snapshot.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      throw waiting(`RDS to delete ${DBInstanceIdentifier}`, context, {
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
        "PubliclyAccessible",
        "MonitoringRoleArn",
        ...(desired?.EnablePerformanceInsights === false ? INSIGHTS : []),
      ],
      {
        MaxAllocatedStorage:
          "Set it to the value of AllocatedStorage to turn it off.",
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
      desired.BackupRetentionPeriod === 0 &&
      previous.BackupRetentionPeriod !== 0 &&
      desired.DeleteAutomatedBackups !== true
    ) {
      return "A BackupRetentionPeriod of 0 deletes all automated backups of the DB instance. Set DeleteAutomatedBackups to true as well if you want that.";
    }
    if (
      desired.DBClusterIdentifier &&
      desired.DBSubnetGroupName !== previous.DBSubnetGroupName &&
      !isUnknownAfterApply(desired.DBSubnetGroupName)
    ) {
      return "The Aurora cluster decides the DBSubnetGroupName of its instances. Change it on the cluster, and keep the value here.";
    }
    return undefined;
  },

  deriveParams: ({ config }) => {
    const ofCluster = isSet(config, "DBClusterIdentifier");
    const aurora = Boolean(config.Engine?.startsWith("aurora-"));
    if (aurora !== ofCluster) {
      throw new Error(
        aurora
          ? `The Engine ${config.Engine} needs DBClusterIdentifier, because Aurora keeps the data in a cluster. Declare an RDSDBCluster first.`
          : `DBClusterIdentifier needs an Aurora Engine. RDS makes the instances of a Multi-AZ cluster itself.`,
      );
    }
    if (ofCluster) {
      assertUnset(
        config,
        OF_CLUSTER,
        "The Aurora cluster decides this for its instances.",
      );
    } else {
      assertSet(config, ["AllocatedStorage", "MasterUsername"], `The ${KIND}`);
      assertUnset(config, ["PromotionTier"], "Only Aurora uses it.");
      assertPassword(KIND, config);
      assertDeletion(KIND, config);
    }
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

export type RDSDBInstanceInstance = InstanceType<typeof RDSDBInstance>;

async function findInstance(
  DBInstanceIdentifier: string,
): Promise<LiveInstance | undefined> {
  const rds = rdsClient();
  try {
    const { DBInstances } = await rds.describeDBInstances({
      DBInstanceIdentifier,
    });
    return DBInstances.find(
      (instance) => instance.DBInstanceIdentifier === DBInstanceIdentifier,
    );
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function requireInstance(name: string): Promise<LiveInstance> {
  const instance = await findInstance(name);
  if (!instance) throw new ResourceNotFoundError(`The ${KIND} was not found`);
  return instance;
}

const pendingOf = (live: LiveInstance): Pending =>
  live.PendingModifiedValues ?? {};

const portOf = (live: LiveInstance) =>
  live.Endpoint?.Port ?? live.DbInstancePort;

/**
 * Returns the live settings under the names and in the form of the config.
 * When changes wait for the maintenance window on purpose, a change that waits
 * counts as made.
 */
function readParams(
  instance: LiveInstance,
  config: Partial<RDSDBInstanceCreateParams> | undefined,
) {
  const pending = config?.ApplyImmediately === false ? pendingOf(instance) : {};
  const live = { ...instance, ...pending };
  const storage = live.AllocatedStorage;
  const atLeast = (wanted: unknown) =>
    typeof wanted === "number" && storage !== undefined && storage >= wanted
      ? wanted
      : storage;
  const read = {
    DBInstanceClass: live.DBInstanceClass,
    EngineVersion:
      live.EngineVersion &&
      readVersion(live.EngineVersion, config?.EngineVersion),
    EngineLifecycleSupport: live.EngineLifecycleSupport,
    AllocatedStorage: atLeast(config?.AllocatedStorage),
    MaxAllocatedStorage:
      live.MaxAllocatedStorage ?? atLeast(config?.MaxAllocatedStorage),
    StorageType: live.StorageType,
    Iops: live.Iops,
    StorageThroughput: live.StorageThroughput,
    ManageMasterUserPassword: Boolean(live.MasterUserSecret?.SecretArn),
    Port: pending.Port ?? portOf(instance),
    VpcSecurityGroupIds: live.VpcSecurityGroups?.filter(
      ({ Status }) => Status !== "removing",
    ).map(({ VpcSecurityGroupId }) => VpcSecurityGroupId),
    DBSubnetGroupName:
      pending.DBSubnetGroupName ?? live.DBSubnetGroup?.DBSubnetGroupName,
    PubliclyAccessible: live.PubliclyAccessible,
    NetworkType: live.NetworkType,
    MultiAZ: live.MultiAZ,
    DBParameterGroupName: live.DBParameterGroups?.[0]?.DBParameterGroupName,
    OptionGroupName: live.OptionGroupMemberships?.find(
      ({ Status }) => !/remov/.test(Status),
    )?.OptionGroupName,
    BackupRetentionPeriod: live.BackupRetentionPeriod,
    PreferredBackupWindow: live.PreferredBackupWindow,
    PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
    CopyTagsToSnapshot: live.CopyTagsToSnapshot,
    AutoMinorVersionUpgrade: live.AutoMinorVersionUpgrade,
    CACertificateIdentifier: live.CACertificateIdentifier,
    EnableIAMDatabaseAuthentication: live.IAMDatabaseAuthenticationEnabled,
    MonitoringInterval: live.MonitoringInterval,
    MonitoringRoleArn: live.MonitoringRoleArn,
    DatabaseInsightsMode: live.DatabaseInsightsMode,
    EnablePerformanceInsights: live.PerformanceInsightsEnabled,
    PerformanceInsightsKMSKeyId: live.PerformanceInsightsKMSKeyId,
    PerformanceInsightsRetentionPeriod: live.PerformanceInsightsRetentionPeriod,
    EnableCloudwatchLogsExports: live.EnabledCloudwatchLogsExports ?? [],
    PromotionTier: live.PromotionTier,
    DeletionProtection: live.DeletionProtection,
  };
  return inConfigOrder(read, config, [
    "VpcSecurityGroupIds",
    "EnableCloudwatchLogsExports",
  ]);
}

type UpdateRequest = Partial<
  Omit<RDSDBInstanceUpdateParams, keyof ApplyParams | "Tags">
>;

function updateRequest(
  patch: RDSDBInstanceUpdateParams,
  params: RDSDBInstanceUpdateParams,
  live: LiveInstance,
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
  if (patch.Port !== undefined) request.Port = patch.Port;
  if (patch.EnableCloudwatchLogsExports) {
    request.EnableCloudwatchLogsExports = patch.EnableCloudwatchLogsExports;
  }

  const current = readParams(live, params);
  const pending = pendingOf(live);
  if (
    patch.EngineVersion !== undefined &&
    (current.EngineVersion !== patch.EngineVersion || pending.EngineVersion)
  ) {
    request.EngineVersion = patch.EngineVersion;
  }

  const storage = changedParams(patch, params, STORAGE);
  if (
    current.AllocatedStorage === patch.AllocatedStorage &&
    !pending.AllocatedStorage
  ) {
    delete storage.AllocatedStorage;
  }
  if (Object.keys(storage).length > 0) {
    const size = Math.max(
      live.AllocatedStorage ?? 0,
      params.AllocatedStorage ?? 0,
    );
    const type = patch.StorageType ?? live.StorageType;
    // RDS needs the IOPS with each change of such storage, also if it stays.
    const keepsIops =
      type === live.StorageType &&
      (type === "io1" ||
        type === "io2" ||
        (type === "gp3" && (live.AllocatedStorage ?? 0) >= 400));
    Object.assign(
      request,
      withoutUndefined({
        ...storage,
        AllocatedStorage: size,
        Iops: params.Iops ?? (keepsIops ? live.Iops : undefined),
      }),
    );
  }
  return request;
}
