// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  DescribeDBInstancesOutput,
  ModifyDBInstanceInput,
} from "@notation/blueprints-aws-neptune";
import { tagsValue } from "src/resources/tags";
import {
  asOne,
  assertApplied,
  assertDeletable,
  assertSet,
  assertTogether,
  changedParams,
  databaseExists,
  deletable,
  onlyManaged,
  rejectDatabaseChange,
  settled,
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
    () => import("@notation/blueprints-aws-neptune/db-instance"),
  )
).values;

export type NeptuneDBInstanceKey = { DBInstanceIdentifier: string };

export type NeptuneDBInstanceUpdateParams = {
  DBInstanceClass: string;
  DBParameterGroupName?: string;
  PreferredMaintenanceWindow?: string;
  AutoMinorVersionUpgrade?: boolean;
  PubliclyAccessible?: boolean;
  CopyTagsToSnapshot?: boolean;
  MonitoringInterval?: number;
  MonitoringRoleArn?: string;
  PromotionTier?: number;
  Tags?: Tags;
};

export type NeptuneDBInstanceCreateParams = NeptuneDBInstanceKey &
  NeptuneDBInstanceUpdateParams & {
    Engine: "neptune";
    DBClusterIdentifier: string;
    AvailabilityZone?: string;
  };

export type NeptuneDBInstanceReadResult = {
  DBInstanceArn: string;
  DbiResourceId: string;
  Endpoint: { Address: string; Port: number; HostedZoneId?: string };
};

export type NeptuneDBInstanceSchema = {
  Key: NeptuneDBInstanceKey;
  CreateParams: NeptuneDBInstanceCreateParams;
  UpdateParams: NeptuneDBInstanceUpdateParams;
  ReadResult: NeptuneDBInstanceReadResult;
};

type LiveInstance = DescribeDBInstancesOutput["DBInstances"][number];

const KIND = "DB instance";

/** The params that an update sends under their own name. */
const UPDATED = [
  "DBInstanceClass",
  "DBParameterGroupName",
  "PreferredMaintenanceWindow",
  "AutoMinorVersionUpgrade",
  "PubliclyAccessible",
  "CopyTagsToSnapshot",
  "MonitoringInterval",
  "MonitoringRoleArn",
  "PromotionTier",
];

const MONITORING = asOne(["MonitoringInterval", "MonitoringRoleArn"]);

/** The params that config can stop setting. */
const RESETS = ["MonitoringRoleArn", "PubliclyAccessible", "Tags"];

const fixed = (name: string) => () =>
  `Neptune can't change ${name} of a DB instance, and deploy doesn't replace an untested resource. Keep the value. To change it, declare an instance with another ID and name, deploy, and then remove the old one. The data stays in the cluster.`;

const neptuneDBInstance = resource<NeptuneDBInstanceSchema>({
  type: "aws/neptune/NeptuneDBInstance",
  provider: "@notation/aws/resources/neptune",
  deletes: "a server of the cluster, but not the data",
  requireCreateResult: true,
  readLagsCreate: true,
});

const neptuneDBInstanceSchema = neptuneDBInstance.defineSchema({
  /** The name, in lowercase. It is part of the address of the instance. */
  DBInstanceIdentifier: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBInstanceIdentifier"),
  },
  Engine: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.Engine),
    rejectReplace: fixed("Engine"),
  },
  /**
   * The cluster that the instance belongs to. The first instance of a cluster
   * handles the writes, and the others are replicas.
   */
  DBClusterIdentifier: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: databaseName(63),
    rejectReplace: fixed("DBClusterIdentifier"),
  },
  /** Such as `db.r6g.large` or `db.serverless`. A change interrupts it. */
  DBInstanceClass: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.startsWith("db.")),
  },
  AvailabilityZone: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: fixed("AvailabilityZone"),
  },
  /** The values of another group only apply after you reboot the instance. */
  DBParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: lowercaseName,
  },
  /** In UTC, such as `sun:04:30-sun:05:30`. */
  PreferredMaintenanceWindow: {
    propertyType: "param",
    presence: "optional",
    value: maintenanceWindow,
  },
  /** Without it, Neptune uses `true`. */
  AutoMinorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether the address has a public IP. Deploy always sends this. */
  PubliclyAccessible: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  CopyTagsToSnapshot: {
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
  /** The order in which replicas become the writer. `0` comes first. */
  PromotionTier: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(15)),
  },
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
} as const);

/**
 * A server of a Neptune cluster. The cluster keeps the data, and decides the
 * network, the backups and the version.
 *
 * Create fails when an instance has the name, and deploy doesn't take it over.
 * A delete leaves the data in the cluster, but nothing can read it without an
 * instance. The deletion protection of the cluster doesn't cover its instances.
 *
 * Follows the blueprint `aws/neptune/db-instance` at version 1.0.0.
 */
export const NeptuneDBInstance = neptuneDBInstanceSchema.defineOperations({
  create: async (params) => {
    const name = params.DBInstanceIdentifier;
    if (await findInstance(name)) throw databaseExists(KIND, name);
    const { Tags: tags, ...settings } = params;
    try {
      await neptuneClient().createDBInstance({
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
  // would ask for another instance.
  read: async ({ DBInstanceIdentifier }, context, params) => {
    const live = await requireInstance(DBInstanceIdentifier);
    settled(KIND, live.DBInstanceStatus, context);
    return {
      DBInstanceIdentifier,
      ...onlyManaged(readParams(live), params, ["PubliclyAccessible"]),
      Tags: await neptuneTags.read(live.DBInstanceArn),
      DBInstanceArn: live.DBInstanceArn,
      DbiResourceId: live.DbiResourceId,
      Endpoint: live.Endpoint && {
        Address: live.Endpoint.Address,
        Port: live.Endpoint.Port,
        HostedZoneId: live.Endpoint.HostedZoneId,
      },
    } as NeptuneDBInstanceReadResult;
  },

  update: async ({ DBInstanceIdentifier }, patch, params, state, context) =>
    updateDatabase<LiveInstance, NeptuneDBInstanceUpdateParams>({
      kind: KIND,
      recordedId: state.DbiResourceId,
      context,
      patch,
      params,
      find: () => requireInstance(DBInstanceIdentifier),
      describe: (live) => ({
        name: DBInstanceIdentifier,
        id: live.DbiResourceId,
        arn: live.DBInstanceArn,
        status: live.DBInstanceStatus,
      }),
      read: readParams,
      request: () => {
        const input = changedParams(patch, params, UPDATED, [MONITORING]);
        return { input, sent: Object.keys(input) };
      },
      send: (input) =>
        neptuneClient().modifyDBInstance({
          ...input,
          DBInstanceIdentifier,
        } satisfies WithoutRename<ModifyDBInstanceInput> as ModifyDBInstanceInput),
    }),

  delete: async ({ DBInstanceIdentifier }, state, context) =>
    keepContext(context, async () => {
      const live = await findInstance(DBInstanceIdentifier);
      if (!live) return;
      if (live.DBInstanceStatus === "deleting") {
        throw waiting(`Neptune to delete ${DBInstanceIdentifier}`, context);
      }
      if (context?.deleting) {
        return assertApplied(KIND, ["its deletion"], context);
      }
      assertDeletable(
        KIND,
        DBInstanceIdentifier,
        { protected: false, id: live.DbiResourceId },
        { id: state.DbiResourceId },
      );
      deletable(KIND, live.DBInstanceStatus, context);
      await deleteDatabase(
        KIND,
        DBInstanceIdentifier,
        context,
        // The data stays in the cluster, so an instance has no snapshot.
        () =>
          neptuneClient().deleteDBInstance({
            DBInstanceIdentifier,
            SkipFinalSnapshot: true,
          }),
        {
          refused: `Check the state of the ${KIND} and its cluster in Neptune. Start the cluster first if it is stopped.`,
        },
      );
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this DB instance would cut off its clients. Declare another one with its own ID and name, deploy, then remove this one.";
    }
    return desired && rejectDatabaseChange(KIND, previous, desired, RESETS);
  },

  deriveParams: ({ config }) => {
    const on = (value: unknown) => Number(value) > 0;
    assertTogether(config, ["MonitoringRoleArn"], "MonitoringInterval", on);
    if (on(config.MonitoringInterval)) {
      assertSet(config, ["MonitoringRoleArn"], "MonitoringInterval");
    }
    return {};
  },
});

export type NeptuneDBInstanceInstance = InstanceType<typeof NeptuneDBInstance>;

async function findInstance(
  DBInstanceIdentifier: string,
): Promise<LiveInstance | undefined> {
  try {
    const { DBInstances } = await neptuneClient().describeDBInstances({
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

/** Returns the live settings under the names of the config. */
const readParams = (live: LiveInstance) => ({
  DBInstanceClass: live.DBInstanceClass,
  DBParameterGroupName: live.DBParameterGroups?.[0]?.DBParameterGroupName,
  PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
  AutoMinorVersionUpgrade: live.AutoMinorVersionUpgrade,
  PubliclyAccessible: live.PubliclyAccessible,
  CopyTagsToSnapshot: live.CopyTagsToSnapshot,
  MonitoringInterval: live.MonitoringInterval,
  MonitoringRoleArn: live.MonitoringRoleArn,
  PromotionTier: live.PromotionTier,
});
