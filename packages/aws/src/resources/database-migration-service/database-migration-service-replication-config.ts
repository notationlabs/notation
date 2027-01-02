// Checking level: untested
import * as v from "valibot";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateReplicationConfigOutput,
  DescribeReplicationConfigsOutput,
} from "@notation/blueprints-aws-database-migration-service";
import { tagsValue } from "src/resources/tags";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { databaseMigrationServiceClient } from "./client";
import {
  arn,
  dnsNameServersValue,
  inConfigCase,
  isStateRefusal,
  keptSetting,
  maintenanceWindowValue,
  messageOf,
  optional,
  readTags,
  required,
  text,
  updateTags,
} from "./shared";

const values = (
  await optionalPackage(
    "database-migration-service",
    () =>
      import("@notation/blueprints-aws-database-migration-service/replication-config"),
  )
).values;

const capacityUnits = v.picklist(
  [1, 2, 4, 8, 16, 32, 64, 128, 192, 256, 384],
  "Expected 1, 2, 4, 8, 16, 32, 64, 128, 192, 256 or 384",
);

const computeConfig = v.pipe(
  v.strictObject({
    MaxCapacityUnits: capacityUnits,
    MinCapacityUnits: v.optional(capacityUnits),
    MultiAZ: v.optional(v.boolean()),
    AvailabilityZone: v.optional(text),
    ReplicationSubnetGroupId: v.optional(text),
    VpcSecurityGroupIds: v.optional(v.pipe(v.array(text), v.minLength(1))),
    KmsKeyId: v.optional(arn),
    DnsNameServers: v.optional(dnsNameServersValue),
    PreferredMaintenanceWindow: v.optional(maintenanceWindowValue),
  }),
  v.check(
    ({ MultiAZ, AvailabilityZone }) =>
      !MultiAZ || AvailabilityZone === undefined,
    "AvailabilityZone can't go with MultiAZ",
  ),
  v.check(
    ({ MinCapacityUnits = 1, MaxCapacityUnits }) =>
      MinCapacityUnits <= MaxCapacityUnits,
    "MinCapacityUnits can't be larger than MaxCapacityUnits",
  ),
);
type ComputeConfig = v.InferOutput<typeof computeConfig>;

/** Returns undefined for a text that isn't a JSON object. */
function parsed(json: unknown): Record<string, unknown> | undefined {
  if (typeof json !== "string") return undefined;
  try {
    const value: unknown = JSON.parse(json);
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const jsonObject = v.pipe(
  v.string(),
  v.check((json) => parsed(json) !== undefined, "Expected a JSON object"),
);

export type DatabaseMigrationServiceReplicationConfigKey = {
  ReplicationConfigArn: string;
};

type Settings = {
  ReplicationConfigIdentifier: string;
  SourceEndpointArn: string;
  TargetEndpointArn: string;
  ReplicationType: (typeof values)["ReplicationType"][number];
  ComputeConfig: ComputeConfig;
  TableMappings: string;
  ReplicationSettings?: string;
};

export type DatabaseMigrationServiceReplicationConfigUpdateParams = Settings & {
  Tags?: Tags;
};

export type DatabaseMigrationServiceReplicationConfigCreateParams =
  DatabaseMigrationServiceReplicationConfigUpdateParams & {
    ResourceIdentifier?: string;
  };

export type DatabaseMigrationServiceReplicationConfigSchema = {
  Key: DatabaseMigrationServiceReplicationConfigKey;
  CreateParams: DatabaseMigrationServiceReplicationConfigCreateParams;
  UpdateParams: DatabaseMigrationServiceReplicationConfigUpdateParams;
  ReadResult: {};
};

const replicationConfigSchema =
  resource<DatabaseMigrationServiceReplicationConfigSchema>({
    type: "aws/database-migration-service/DatabaseMigrationServiceReplicationConfig",
    provider: "@notation/aws/resources/database-migration-service",
    deletes: "progress, statistics and detailed logs",
    untested: true,
  }).defineSchema({
    ReplicationConfigArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    ReplicationConfigIdentifier: { ...required, value: text },
    SourceEndpointArn: { ...required, value: arn },
    TargetEndpointArn: { ...required, value: arn },
    ReplicationType: {
      ...required,
      value: v.picklist(values.ReplicationType),
    },
    /** The capacity, in DMS capacity units, and the network. */
    ComputeConfig: { ...required, value: computeConfig },
    /** Which tables to copy, as JSON. */
    TableMappings: { ...required, value: jsonObject },
    /** As JSON. Deploy compares only the settings that it contains. */
    ReplicationSettings: { ...optional, value: jsonObject },
    Tags: { ...optional, default: {}, value: tagsValue },
    /** The last part of the ARN. */
    ResourceIdentifier: {
      ...optional,
      immutable: true,
      rejectReplace: () =>
        "DMS can't change ResourceIdentifier of a replication configuration. Set it back, or declare another configuration with its own ID.",
      value: text,
    },
  } as const);

/**
 * Untested. Replacement is disabled. The endpoints, capacity and rules of a
 * serverless replication. Deploy never starts or stops the replication.
 *
 * Follows the blueprint `aws/database-migration-service/replication-config` at
 * version 1.0.0.
 */
export const DatabaseMigrationServiceReplicationConfig =
  replicationConfigSchema.defineOperations({
    create: async ({ Tags, ...request }) => {
      const name = request.ReplicationConfigIdentifier;
      let answer: CreateReplicationConfigOutput;
      try {
        answer = await databaseMigrationServiceClient().createReplicationConfig(
          { ...request, Tags: tagList(Tags, "Key", "Value") },
        );
      } catch (error) {
        if (matchError(error)?.kind !== "already exists") {
          throw mapToStandardCreateError(error);
        }
        throw new Error(
          `Refusing to take over the replication configuration ${name}, which already exists. Choose another name. If an interrupted deploy made it, delete it in DMS and deploy again.`,
          { cause: error },
        );
      }
      const ReplicationConfigArn =
        answer.ReplicationConfig?.ReplicationConfigArn;
      if (!ReplicationConfigArn) {
        throw new Error(
          `DMS returned no ARN for the replication configuration ${name}. Check it in DMS before you deploy again.`,
        );
      }
      return { ReplicationConfigArn };
    },

    // ResourceIdentifier is left out, because it can't change.
    read: async ({ ReplicationConfigArn }, _context, params) => {
      const live = await readConfig(ReplicationConfigArn);
      return {
        ReplicationConfigArn,
        ReplicationConfigIdentifier: inConfigCase(
          live.ReplicationConfigIdentifier,
          params?.ReplicationConfigIdentifier as string,
        ),
        SourceEndpointArn: live.SourceEndpointArn,
        TargetEndpointArn: live.TargetEndpointArn,
        ReplicationType: live.ReplicationType,
        ComputeConfig: readCompute(live, params?.ComputeConfig),
        TableMappings: sameJson(live.TableMappings, params?.TableMappings),
        ...(params?.ReplicationSettings !== undefined && {
          ReplicationSettings: configuredJson(
            live.ReplicationSettings,
            params.ReplicationSettings,
          ),
        }),
        Tags: await readTags(ReplicationConfigArn),
      };
    },

    update: async ({ ReplicationConfigArn }, patch, params) => {
      const { Tags, ...settings } = params;
      const live = await readConfig(ReplicationConfigArn);
      // AWS doesn't say what the call does to a setting that it leaves out, so
      // it gets all settings of config, and the capacity and network that AWS
      // chose.
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        try {
          await databaseMigrationServiceClient().modifyReplicationConfig({
            ReplicationConfigArn,
            ReplicationConfigIdentifier: settings.ReplicationConfigIdentifier,
            SourceEndpointArn: settings.SourceEndpointArn,
            TargetEndpointArn: settings.TargetEndpointArn,
            ReplicationType: settings.ReplicationType,
            TableMappings: settings.TableMappings,
            // The live ones aren't sent back. They name the log group and stream,
            // which AWS refuses in an update.
            ReplicationSettings: settings.ReplicationSettings,
            ComputeConfig: wholeCompute(live, settings.ComputeConfig),
          });
        } catch (error) {
          if (!isStateRefusal(error)) throw mapToStandardError(error);
          throw new Error(
            `DMS refused to change ${nameOf(live)}: ${messageOf(error)} Stop its replication in DMS and deploy again. After its first start, DMS can refuse some changes even then. Declare another configuration for those.`,
            { cause: error },
          );
        }
      }
      if ("Tags" in patch) await updateTags(ReplicationConfigArn, Tags);
    },

    delete: async ({ ReplicationConfigArn }, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(readConfig(ReplicationConfigArn));
        if (!live) return;
        const what = `DMS to delete ${nameOf(live)}`;
        if (context?.deleting) throw waiting(what, context);
        try {
          await databaseMigrationServiceClient().deleteReplicationConfig({
            ReplicationConfigArn,
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.kind === "not found") return;
          if (!isStateRefusal(error))
            throw mapToStandardError(error, { known });
          throw new ResourceDeletionRefusedError(
            `DMS refused to delete ${nameOf(live)}: ${messageOf(error)} If its replication runs, stop it in DMS first.`,
            { cause: error },
          );
        }
        throw waiting(what, context, { deleting: true });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this DatabaseMigrationServiceReplicationConfig would delete the progress, statistics and logs of its replication.";
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed =
        removedCompute(previous.ComputeConfig, desired.ComputeConfig) ??
        removedJson(previous.ReplicationSettings, desired.ReplicationSettings);
      return removed && keptSetting(removed);
    },
  });

export type DatabaseMigrationServiceReplicationConfigInstance = InstanceType<
  typeof DatabaseMigrationServiceReplicationConfig
>;

type LiveConfig =
  DescribeReplicationConfigsOutput["ReplicationConfigs"][number];

const nameOf = (live: LiveConfig) =>
  `the replication configuration ${live.ReplicationConfigIdentifier}`;

async function readConfig(arn: string): Promise<LiveConfig> {
  const name = "DatabaseMigrationServiceReplicationConfig";
  const live = await readOrMissing(name, () =>
    findEntry(
      async (Marker) => {
        const page =
          await databaseMigrationServiceClient().describeReplicationConfigs({
            Marker,
          });
        return { entries: page.ReplicationConfigs, next: page.Marker };
      },
      (entry) => [entry.ReplicationConfigArn],
      [arn],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${name} was not found`);
  return live;
}

/** Returns only what config sets, because AWS fills in the other members. */
function readCompute(
  live: LiveConfig,
  config: ComputeConfig | undefined,
): ComputeConfig {
  const actual = live.ComputeConfig as ComputeConfig;
  const { ComputeConfig } = observedSettings<{ ComputeConfig?: ComputeConfig }>(
    ["ComputeConfig"],
    {
      ComputeConfig: {
        ...actual,
        PreferredMaintenanceWindow: inConfigCase(
          actual.PreferredMaintenanceWindow,
          config?.PreferredMaintenanceWindow,
        ),
      },
    },
    { ComputeConfig: config },
  );
  return ComputeConfig ?? actual;
}

/** DMS refuses an Availability Zone together with MultiAZ. */
function wholeCompute(live: LiveConfig, config: ComputeConfig): ComputeConfig {
  const { AvailabilityZone, ...actual } = live.ComputeConfig as ComputeConfig;
  const whole = { ...actual, ...config };
  return whole.MultiAZ || actual.MultiAZ
    ? whole
    : {
        ...whole,
        AvailabilityZone: config.AvailabilityZone ?? AvailabilityZone,
      };
}

function removedCompute(
  previous: ComputeConfig | undefined,
  desired: ComputeConfig | undefined,
): string | undefined {
  if (!isPlainObject(previous) || !isPlainObject(desired)) return undefined;
  const { AvailabilityZone, ...rest } = previous as ComputeConfig;
  // With MultiAZ, DMS chooses the zones.
  return removedMember(
    (desired as ComputeConfig).MultiAZ ? rest : previous,
    desired,
    "ComputeConfig",
  );
}

function removedJson(previous: unknown, desired: unknown): string | undefined {
  if (isUnknownAfterApply(desired)) return undefined;
  return removedMember(
    parsed(previous),
    parsed(desired),
    "ReplicationSettings",
  );
}

/** DMS can format JSON in its own way. */
const sameJson = (live: string, config: unknown): string =>
  typeof config === "string" &&
  parsed(live) !== undefined &&
  sameValue(parsed(live), parsed(config))
    ? config
    : live;

/** DMS fills in the settings that config leaves out. */
function configuredJson(live: string | undefined, config: unknown): string {
  const actual = parsed(live);
  const wanted = parsed(config);
  if (!actual || !wanted) return live ?? "";
  const configured = onlyConfigured(actual, wanted);
  return sameValue(configured, wanted)
    ? (config as string)
    : JSON.stringify(configured);
}
