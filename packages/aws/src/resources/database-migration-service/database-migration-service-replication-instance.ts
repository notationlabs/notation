// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateReplicationInstanceOutput,
  DescribeReplicationInstancesOutput,
} from "@notation/blueprints-aws-database-migration-service";
import { tagsValue } from "src/resources/tags";
import {
  change,
  orMissing,
  readOrMissing,
  removedParam,
} from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { databaseMigrationServiceClient } from "./client";
import {
  dnsNameServersValue,
  inConfigCase,
  isStateRefusal,
  keptSetting,
  maintenanceWindowValue,
  messageOf,
  optional,
  output,
  readTags,
  required,
  text,
  updateTags,
  type Context,
} from "./shared";

export type DatabaseMigrationServiceReplicationInstanceKey = {
  ReplicationInstanceArn: string;
};

type Settings = {
  ReplicationInstanceIdentifier: string;
  ReplicationInstanceClass: string;
  AllocatedStorage?: number;
  VpcSecurityGroupIds?: string[];
  PreferredMaintenanceWindow?: string;
  MultiAZ?: boolean;
  EngineVersion?: string;
  AutoMinorVersionUpgrade?: boolean;
  NetworkType?: string;
};

export type DatabaseMigrationServiceReplicationInstanceUpdateParams =
  Settings & { AllowMajorVersionUpgrade?: boolean; Tags?: Tags };

export type DatabaseMigrationServiceReplicationInstanceCreateParams =
  DatabaseMigrationServiceReplicationInstanceUpdateParams & {
    PubliclyAccessible: boolean;
    AvailabilityZone?: string;
    ReplicationSubnetGroupIdentifier?: string;
    KmsKeyId?: string;
    DnsNameServers?: string;
    ResourceIdentifier?: string;
  };

export type DatabaseMigrationServiceReplicationInstanceReadResult = {
  ReplicationInstancePrivateIpAddress?: string;
  ReplicationInstancePublicIpAddress?: string;
};

export type DatabaseMigrationServiceReplicationInstanceSchema = {
  Key: DatabaseMigrationServiceReplicationInstanceKey;
  CreateParams: DatabaseMigrationServiceReplicationInstanceCreateParams;
  UpdateParams: DatabaseMigrationServiceReplicationInstanceUpdateParams;
  ReadResult: DatabaseMigrationServiceReplicationInstanceReadResult;
};

const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `DMS can't change ${name} of a replication instance. Set ${name} back, or declare another instance with its own ID and name, move the tasks to it, and then remove this one.`,
  }) as const;

const replicationInstanceSchema =
  resource<DatabaseMigrationServiceReplicationInstanceSchema>({
    type: "aws/database-migration-service/DatabaseMigrationServiceReplicationInstance",
    provider: "@notation/aws/resources/database-migration-service",
    deletes: "task logs and cached changes",
    untested: true,
    // EC2 refuses to delete a security group that an instance uses.
    blocksDeleteOf: ["aws/ec2/EC2SecurityGroup"],
  }).defineSchema({
    ReplicationInstanceArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    ReplicationInstanceIdentifier: {
      ...required,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!.*--)[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/,
          "Expected 1 to 63 lowercase letters, digits and single hyphens that start with a letter and don't end with a hyphen",
        ),
      ),
    },
    /** Such as `dms.t3.medium`. A change restarts the instance. */
    ReplicationInstanceClass: {
      ...required,
      value: v.pipe(text, v.maxLength(30)),
    },
    /** In GB. It can only grow. */
    AllocatedStorage: {
      ...optional,
      value: v.pipe(v.number(), v.integer(), v.minValue(1)),
    },
    VpcSecurityGroupIds: {
      ...optional,
      value: v.pipe(v.array(text), v.minLength(1)),
    },
    /** In UTC and lower case, such as `sun:03:00-sun:03:30`. */
    PreferredMaintenanceWindow: { ...optional, value: maintenanceWindowValue },
    /** Whether DMS keeps a second instance in another Availability Zone. */
    MultiAZ: { ...optional, value: v.boolean() },
    /** A newer version than this one is fine, such as after an upgrade by AWS. */
    EngineVersion: {
      ...optional,
      value: v.pipe(
        v.string(),
        v.regex(/^\d+(\.\d+)+$/, "Expected a version such as 3.5.4"),
      ),
    },
    /** Needed for a change of `EngineVersion` to another major version. */
    AllowMajorVersionUpgrade: { ...optional, value: v.boolean() },
    /** AWS turns it on by default. */
    AutoMinorVersionUpgrade: { ...optional, value: v.boolean() },
    /** `IPV4` or `DUAL`. */
    NetworkType: { ...optional, value: text },
    Tags: { ...optional, default: {}, value: tagsValue },
    /** Whether the instance gets a public IP address. */
    PubliclyAccessible: {
      ...required,
      ...fixed("PubliclyAccessible"),
      value: v.boolean(),
    },
    AvailabilityZone: {
      ...optional,
      ...fixed("AvailabilityZone"),
      value: text,
    },
    ReplicationSubnetGroupIdentifier: {
      ...optional,
      ...fixed("ReplicationSubnetGroupIdentifier"),
      value: text,
    },
    /** By default, the key that AWS manages for DMS. */
    KmsKeyId: { ...optional, ...fixed("KmsKeyId"), value: text },
    /** Up to four addresses with commas between them. */
    DnsNameServers: {
      ...optional,
      ...fixed("DnsNameServers"),
      value: dnsNameServersValue,
    },
    /** The last part of the ARN. */
    ResourceIdentifier: {
      ...optional,
      ...fixed("ResourceIdentifier"),
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!.*--)[A-Za-z]([A-Za-z0-9-]{0,29}[A-Za-z0-9])?$/,
          "Expected 1 to 31 letters, digits and single hyphens that start with a letter and don't end with a hyphen",
        ),
      ),
    },
    ReplicationInstancePrivateIpAddress: output,
    ReplicationInstancePublicIpAddress: output,
  } as const);

/**
 * Untested. Replacement is disabled. The server that runs the replication tasks
 * of Database Migration Service. Deploy applies each change at once, and some
 * changes restart the instance and interrupt its tasks.
 *
 * Follows the blueprint `aws/database-migration-service/replication-instance`
 * at version 1.0.0.
 */
export const DatabaseMigrationServiceReplicationInstance =
  replicationInstanceSchema.defineOperations({
    create: async (params) => {
      const { AllowMajorVersionUpgrade: _, Tags, ...request } = params;
      if (request.MultiAZ && request.AvailabilityZone !== undefined) {
        throw new Error(
          "A replication instance with MultiAZ can't have AvailabilityZone.",
        );
      }
      const name = request.ReplicationInstanceIdentifier;
      let answer: CreateReplicationInstanceOutput;
      try {
        answer =
          await databaseMigrationServiceClient().createReplicationInstance({
            ...request,
            Tags: tagList(Tags, "Key", "Value"),
          });
      } catch (error) {
        if (matchError(error)?.kind !== "already exists") {
          throw mapToStandardCreateError(error);
        }
        throw new Error(
          `Refusing to take over the replication instance ${name}, which already exists. Choose another name. If an interrupted deploy made it, delete it in DMS and deploy again.`,
          { cause: error },
        );
      }
      const ReplicationInstanceArn =
        answer.ReplicationInstance?.ReplicationInstanceArn;
      if (!ReplicationInstanceArn) {
        throw new Error(
          `DMS returned no ARN for the replication instance ${name}. Check it in DMS before you deploy again.`,
        );
      }
      return { ReplicationInstanceArn };
    },

    // The params that can't change are left out.
    read: async ({ ReplicationInstanceArn }, context, params) => {
      const live = await readInstance(ReplicationInstanceArn);
      checkAvailable(live, context);
      return {
        ReplicationInstanceArn,
        ...observedSettings<Settings>(SETTINGS, liveSettings(live, params), {
          ...params,
          ReplicationInstanceIdentifier:
            params?.ReplicationInstanceIdentifier ??
            live.ReplicationInstanceIdentifier,
          ReplicationInstanceClass:
            params?.ReplicationInstanceClass ?? live.ReplicationInstanceClass,
        }),
        Tags: await readTags(ReplicationInstanceArn),
        ReplicationInstancePrivateIpAddress:
          live.ReplicationInstancePrivateIpAddress || undefined,
        ReplicationInstancePublicIpAddress:
          live.ReplicationInstancePublicIpAddress || undefined,
      };
    },

    // DMS keeps each setting that a request leaves out.
    update: async (
      { ReplicationInstanceArn },
      patch,
      params,
      _state,
      context,
    ) =>
      keepContext(context, async () => {
        const live = await readInstance(ReplicationInstanceArn);
        checkAvailable(live, context);
        const changes = changedSettings(live, patch, params);
        const names = Object.keys(changes);
        const pending = Object.entries(live.PendingModifiedValues ?? {}).some(
          ([name, value]) => value != null && name in patch,
        );
        if (context?.modified) {
          if (names.length > 0 || pending) {
            throw waiting(`DMS to change ${nameOf(live)}`, context);
          }
        } else if (names.length > 0) {
          checkStorage(live, changes);
          const upgrade = params.AllowMajorVersionUpgrade;
          try {
            await databaseMigrationServiceClient().modifyReplicationInstance({
              ReplicationInstanceArn,
              ...changes,
              ...(changes.EngineVersion !== undefined &&
                upgrade !== undefined && { AllowMajorVersionUpgrade: upgrade }),
              // Otherwise DMS waits for the maintenance window.
              ApplyImmediately: true,
            });
          } catch (error) {
            throw mapToStandardError(error);
          }
          throw waiting(`DMS to change ${nameOf(live)}`, context, {
            modified: true,
          });
        }
        if ("Tags" in patch) {
          await updateTags(ReplicationInstanceArn, params.Tags);
        }
      }),

    delete: async ({ ReplicationInstanceArn }, _state, context) =>
      keepContext(context, async () => {
        const live = await findInstance(ReplicationInstanceArn);
        if (!live) return;
        const status = live.ReplicationInstanceStatus;
        const what = `DMS to delete ${nameOf(live)}`;
        const deletedAt = context?.deletedAt;
        const waits = Number(context?.waits ?? 0);
        if (typeof deletedAt === "number") {
          // A read can be older than the delete call.
          if (status === AVAILABLE && waits - deletedAt > STALE_READS) {
            throw new Error(
              `DMS accepted the delete of ${nameOf(live)}, but it is available again. Check its events in DMS before you try again.`,
            );
          }
          throw waiting(what, context);
        }
        if (status === "deleting") throw waiting(what, context);
        try {
          await databaseMigrationServiceClient().deleteReplicationInstance({
            ReplicationInstanceArn,
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.kind === "not found") return;
          if (!isStateRefusal(error))
            throw mapToStandardError(error, { known });
          if (status !== AVAILABLE && !FAILED.includes(status)) {
            throw waiting(`${nameOf(live)}, which is ${status}`, context);
          }
          throw new ResourceDeletionRefusedError(
            `DMS refused to delete ${nameOf(live)}: ${messageOf(error)} Delete all its replication tasks first, also those made outside Notation.`,
            { cause: error },
          );
        }
        throw waiting(what, context, { deletedAt: waits });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this DatabaseMigrationServiceReplicationInstance would delete the server that runs its replication tasks.";
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, [
        "AllocatedStorage",
        "VpcSecurityGroupIds",
        "PreferredMaintenanceWindow",
        "MultiAZ",
        "EngineVersion",
        "AutoMinorVersionUpgrade",
        "NetworkType",
      ]);
      if (removed) return keptSetting(removed);
      if (isLess(desired.AllocatedStorage, previous.AllocatedStorage)) {
        return STORAGE;
      }
      return typeof desired.EngineVersion === "string" &&
        typeof previous.EngineVersion === "string" &&
        isNewer(previous.EngineVersion, desired.EngineVersion)
        ? `DMS has no documented way back to an older engine version. Set EngineVersion to ${previous.EngineVersion} or a newer one.`
        : undefined;
    },
  });

export type DatabaseMigrationServiceReplicationInstanceInstance = InstanceType<
  typeof DatabaseMigrationServiceReplicationInstance
>;

type LiveInstance =
  DescribeReplicationInstancesOutput["ReplicationInstances"][number];

const AVAILABLE = "available";
const FAILED = [
  "incompatible-credentials",
  "incompatible-network",
  "inaccessible-encryption-credentials",
];
/** How often a read can look unchanged after a delete. */
const STALE_READS = 3;
const STORAGE =
  "DMS can't make the storage of a replication instance smaller. Set AllocatedStorage to its present size or a larger one.";

const SETTINGS = [
  "ReplicationInstanceIdentifier",
  "ReplicationInstanceClass",
  "AllocatedStorage",
  "VpcSecurityGroupIds",
  "PreferredMaintenanceWindow",
  "MultiAZ",
  "EngineVersion",
  "AutoMinorVersionUpgrade",
  "NetworkType",
] as const satisfies (keyof Settings)[];

const nameOf = (live: LiveInstance) =>
  `the replication instance ${live.ReplicationInstanceIdentifier}`;

const findInstance = (arn: string): Promise<LiveInstance | undefined> =>
  orMissing(readInstance(arn));

async function readInstance(arn: string): Promise<LiveInstance> {
  const name = "DatabaseMigrationServiceReplicationInstance";
  const live = await readOrMissing(name, () =>
    findEntry(
      async (Marker) => {
        const page =
          await databaseMigrationServiceClient().describeReplicationInstances({
            Filters: [{ Name: "replication-instance-arn", Values: [arn] }],
            Marker,
          });
        return { entries: page.ReplicationInstances, next: page.Marker };
      },
      (entry) => [entry.ReplicationInstanceArn],
      [arn],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${name} was not found`);
  return live;
}

/** DMS has more statuses than AWS lists, so the others count as changing. */
function checkAvailable(live: LiveInstance, context: Context): void {
  const status = live.ReplicationInstanceStatus;
  if (status === AVAILABLE) return;
  if (FAILED.includes(status)) {
    throw new Error(
      `${nameOf(live).replace("the", "The")} has the status ${status}. Fix the cause in AWS, then deploy again.`,
    );
  }
  throw waiting(`${nameOf(live)}, which is ${status}`, context);
}

const versionParts = (version: string) => version.split(".").map(Number);

function isNewer(version: string, than: string): boolean {
  const [a, b] = [versionParts(version), versionParts(than)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

const isLess = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" && a < b;

/** Returns the live settings in the form that config has them. */
function liveSettings(
  live: LiveInstance,
  config: Partial<Settings> | undefined,
): Settings {
  const wanted = config?.EngineVersion;
  return {
    ReplicationInstanceIdentifier: live.ReplicationInstanceIdentifier,
    ReplicationInstanceClass: live.ReplicationInstanceClass,
    AllocatedStorage: live.AllocatedStorage,
    VpcSecurityGroupIds: live.VpcSecurityGroups?.map(
      ({ VpcSecurityGroupId }) => VpcSecurityGroupId,
    ),
    PreferredMaintenanceWindow: inConfigCase(
      live.PreferredMaintenanceWindow,
      config?.PreferredMaintenanceWindow,
    ),
    MultiAZ: live.MultiAZ,
    EngineVersion:
      typeof wanted === "string" &&
      live.EngineVersion &&
      isNewer(live.EngineVersion, wanted)
        ? wanted
        : live.EngineVersion,
    AutoMinorVersionUpgrade: live.AutoMinorVersionUpgrade,
    NetworkType: inConfigCase(live.NetworkType, config?.NetworkType),
  };
}

/** Returns the settings of the patch that the instance doesn't have yet. */
function changedSettings(
  live: LiveInstance,
  patch: object,
  params: Settings,
): Partial<Settings> {
  const observed = observedSettings<Settings>(
    SETTINGS,
    liveSettings(live, params),
    params,
  );
  return Object.fromEntries(
    SETTINGS.filter(
      (name) =>
        name in patch &&
        params[name] !== undefined &&
        !sameValue(observed[name], params[name]),
    ).map((name) => [name, params[name]]),
  );
}

function checkStorage(live: LiveInstance, changes: Partial<Settings>): void {
  if (isLess(changes.AllocatedStorage, live.AllocatedStorage)) {
    throw new Error(STORAGE);
  }
}
