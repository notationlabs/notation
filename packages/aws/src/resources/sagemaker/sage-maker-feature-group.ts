// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type { UpdateFeatureGroupInput } from "@notation/blueprints-aws-sagemaker";
import { optionalPackage } from "src/resources/utils/optional-package";
import { change } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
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
  readTags,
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
    () => import("@notation/blueprints-aws-sagemaker/feature-group"),
  )
).values;

const name = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9]([_-]*[a-zA-Z0-9]){0,63}$/,
    "Expected 1 to 64 letters, digits, hyphens and underscores, with a letter or digit at each end",
  ),
);

const settings = {
  FeatureDefinitions: v.pipe(
    v.array(
      v.strictObject({
        FeatureName: name,
        FeatureType: v.picklist(values["FeatureDefinitions[].FeatureType"]),
        CollectionType: v.optional(
          v.picklist(values["FeatureDefinitions[].CollectionType"]),
        ),
        CollectionConfig: v.optional(
          v.strictObject({
            VectorConfig: v.strictObject({ Dimension: whole(1, 8192) }),
          }),
        ),
      }),
    ),
    v.minLength(1),
    v.maxLength(2500),
    v.check(
      (features) =>
        new Set(features.map(({ FeatureName }) => FeatureName)).size ===
        features.length,
      "Expected each FeatureName only once",
    ),
  ),
  OnlineStoreConfig: v.strictObject({
    EnableOnlineStore: v.optional(v.boolean()),
    StorageType: v.optional(
      v.picklist(values["OnlineStoreConfig.StorageType"]),
    ),
    TtlDuration: v.optional(
      v.strictObject({
        Unit: v.picklist(values["OnlineStoreConfig.TtlDuration.Unit"]),
        Value: whole(1),
      }),
    ),
    SecurityConfig: v.optional(v.strictObject({ KmsKeyId: v.optional(text) })),
  }),
  OfflineStoreConfig: v.strictObject({
    S3StorageConfig: v.strictObject({
      S3Uri: text,
      KmsKeyId: v.optional(text),
    }),
    DisableGlueTableCreation: v.optional(v.boolean()),
    DataCatalogConfig: v.optional(
      v.strictObject({ TableName: text, Catalog: text, Database: text }),
    ),
    TableFormat: v.optional(
      v.picklist(values["OfflineStoreConfig.TableFormat"]),
    ),
  }),
  ThroughputConfig: v.strictObject({
    ThroughputMode: v.picklist(values["ThroughputConfig.ThroughputMode"]),
    ProvisionedReadCapacityUnits: v.optional(whole(0, 10_000_000)),
    ProvisionedWriteCapacityUnits: v.optional(whole(0, 10_000_000)),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;
type Feature = Setting<"FeatureDefinitions">[number];

export type SageMakerFeatureGroupKey = { FeatureGroupName: string };

export type SageMakerFeatureGroupUpdateParams = {
  FeatureDefinitions: Setting<"FeatureDefinitions">;
  OnlineStoreConfig?: Setting<"OnlineStoreConfig">;
  ThroughputConfig?: Setting<"ThroughputConfig">;
  Tags?: Tags;
};

export type SageMakerFeatureGroupCreateParams = SageMakerFeatureGroupKey &
  SageMakerFeatureGroupUpdateParams & {
    RecordIdentifierFeatureName: string;
    EventTimeFeatureName: string;
    OfflineStoreConfig?: Setting<"OfflineStoreConfig">;
    RoleArn?: string;
    Description?: string;
  };

export type SageMakerFeatureGroupSchema = {
  Key: SageMakerFeatureGroupKey;
  CreateParams: SageMakerFeatureGroupCreateParams;
  UpdateParams: SageMakerFeatureGroupUpdateParams;
  ReadResult: { FeatureGroupArn?: string };
};

const KIND = "a feature group";

const fixed = <const Value extends v.GenericSchema>(
  param: string,
  value: Value,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: fixedParam(KIND, param),
  }) as const;

/**
 * Untested. Replacement is disabled. A table of features in SageMaker Feature
 * Store. Create fails when a group with the name exists. A delete removes the
 * records of the online store, and keeps those of the offline store.
 *
 * Follows the blueprint `aws/sagemaker/feature-group` at version 1.0.0.
 */
export const SageMakerFeatureGroup = resource<SageMakerFeatureGroupSchema>({
  type: "aws/sagemaker/SageMakerFeatureGroup",
  provider: "@notation/aws/resources/sagemaker",
  deletes: "records in the online store",
  requireCreateResult: true,
  untested: true,
})
  .defineSchema({
    FeatureGroupName: {
      ...fixed("FeatureGroupName", name),
      presence: "required",
      primaryKey: true,
    },
    /** The feature whose value identifies a record. */
    RecordIdentifierFeatureName: {
      ...fixed("RecordIdentifierFeatureName", name),
      presence: "required",
    },
    /** The feature with the time of a record. */
    EventTimeFeatureName: {
      ...fixed("EventTimeFeatureName", name),
      presence: "required",
    },
    /** Deploy can add features, but SageMaker never removes or changes one. */
    FeatureDefinitions: {
      propertyType: "param",
      presence: "required",
      value: settings.FeatureDefinitions,
    },
    /** `TtlDuration` can change, and `Standard` can become `Standard_V2`. */
    OnlineStoreConfig: {
      propertyType: "param",
      presence: "optional",
      value: settings.OnlineStoreConfig,
    },
    OfflineStoreConfig: fixed(
      "OfflineStoreConfig",
      settings.OfflineStoreConfig,
    ),
    ThroughputConfig: {
      propertyType: "param",
      presence: "optional",
      value: settings.ThroughputConfig,
    },
    /** The IAM role that writes to the offline store. */
    RoleArn: fixed("RoleArn", text),
    Description: fixed("Description", v.pipe(v.string(), v.maxLength(128))),
    Tags: tagsParam,
    FeatureGroupArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      await createNew(
        nameOf(params),
        () => find(params),
        () =>
          sageMakerClient().createFeatureGroup({
            FeatureGroupName: params.FeatureGroupName,
            RecordIdentifierFeatureName: params.RecordIdentifierFeatureName,
            EventTimeFeatureName: params.EventTimeFeatureName,
            FeatureDefinitions: params.FeatureDefinitions,
            OnlineStoreConfig: params.OnlineStoreConfig,
            OfflineStoreConfig: params.OfflineStoreConfig,
            ThroughputConfig: params.ThroughputConfig,
            RoleArn: params.RoleArn,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
      );
    },

    // The params that can't change are left out.
    read: async (key, context, params) => {
      const live = await read(key);
      checkGroup(key, live, context);
      return {
        FeatureGroupName: key.FeatureGroupName,
        FeatureDefinitions: observedFeatures(
          live.FeatureDefinitions as Feature[],
          params?.FeatureDefinitions,
        ),
        ...observedStores(settingsOf(live), params),
        Tags: await readTags(live.FeatureGroupArn),
        FeatureGroupArn: live.FeatureGroupArn,
      };
    },

    update: (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await read(key);
        checkGroup(key, live, context);
        const status = live.LastUpdateStatus?.Status;
        if (status === "InProgress") {
          throw waitingLong(`SageMaker to update ${nameOf(key)}`, context);
        }
        const made = (context?.made ?? []) as string[];
        if (made.length > 0 && status === "Failed") {
          throw new Error(
            `SageMaker couldn't update ${made.at(-1)} of ${nameOf(key)}. ${live.LastUpdateStatus?.FailureReason ?? ""} Fix the cause, then deploy again.`,
          );
        }
        if (made.length === 0) {
          const unsafe =
            invalidSettings(params) ?? unsafeLive(settingsOf(live), params);
          if (unsafe) throw new Error(unsafe);
        }
        // SageMaker takes one kind of change in a request, and one at a time.
        for (const [param, request] of updates(
          settingsOf(live),
          patch,
          params,
        )) {
          if (made.includes(param)) {
            if (waitsSince(context, "sentAt") <= STALE_READS) {
              throw waitingLong(
                `SageMaker to show the new ${param} of ${nameOf(key)}`,
                context,
              );
            }
            throw new Error(
              `SageMaker reports that it updated ${nameOf(key)}, but ${param} is still different. Check it in SageMaker before you deploy again.`,
            );
          }
          await change(() =>
            sageMakerClient().updateFeatureGroup({
              FeatureGroupName: key.FeatureGroupName,
              ...request,
            }),
          );
          throw waitingLong(
            `SageMaker to update ${param} of ${nameOf(key)}`,
            context,
            {
              made: [...made, param],
              sentAt: Number(context?.waits ?? 0),
            },
          );
        }
        if ("Tags" in patch) await writeTags(live.FeatureGroupArn, params.Tags);
      }),

    delete: (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        find: async () => {
          const live = await find(key);
          return (
            live && {
              status: live.FeatureGroupStatus,
              reason: live.FailureReason,
            }
          );
        },
        changing: ["Creating"],
        remove: () =>
          sageMakerClient().deleteFeatureGroup({
            FeatureGroupName: key.FeatureGroupName,
          }),
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      return (
        invalidSettings(desired) ??
        removedFeature(
          previous.FeatureDefinitions,
          desired.FeatureDefinitions,
        ) ??
        unsafeChange(previous, desired)
      );
    },
  });

export type SageMakerFeatureGroupInstance = InstanceType<
  typeof SageMakerFeatureGroup
>;

type Live = NonNullable<Awaited<ReturnType<typeof find>>>;
type Settings = SageMakerFeatureGroupUpdateParams;

const nameOf = (key: SageMakerFeatureGroupKey) =>
  `the feature group ${key.FeatureGroupName}`;

const settingsOf = (live: object) => live as Settings;

/** Describes a group with all its features, which can take several pages. */
const find = ({ FeatureGroupName }: SageMakerFeatureGroupKey) =>
  findLive(async () => {
    const sageMaker = sageMakerClient();
    const group = await sageMaker.describeFeatureGroup({ FeatureGroupName });
    const FeatureDefinitions = [...(group.FeatureDefinitions ?? [])];
    const tokens = new Set<string>();
    let NextToken = group.NextToken || undefined;
    while (NextToken) {
      if (tokens.has(NextToken)) {
        throw new Error("SageMaker returned the same page of features again");
      }
      tokens.add(NextToken);
      const page = await sageMaker.describeFeatureGroup({
        FeatureGroupName,
        NextToken,
      });
      FeatureDefinitions.push(...(page.FeatureDefinitions ?? []));
      NextToken = page.NextToken || undefined;
    }
    return { ...group, FeatureDefinitions };
  });

async function read(key: SageMakerFeatureGroupKey) {
  const live = await find(key);
  if (!live) {
    throw new ResourceNotFoundError("SageMakerFeatureGroup was not found");
  }
  return live;
}

const checkGroup = (
  key: SageMakerFeatureGroupKey,
  live: Live,
  context: Parameters<typeof checkSettled>[3],
) =>
  checkSettled(
    nameOf(key),
    { status: live.FeatureGroupStatus, reason: live.FailureReason },
    {
      changing: ["Creating", "Deleting"],
      failed: ["CreateFailed", "DeleteFailed"],
    },
    context,
  );

const sameFeature = (a: Feature, b: Feature) =>
  a.FeatureName === b.FeatureName &&
  a.FeatureType === b.FeatureType &&
  a.CollectionType === b.CollectionType &&
  a.CollectionConfig?.VectorConfig?.Dimension ===
    b.CollectionConfig?.VectorConfig?.Dimension;

const missingFeatures = (live: Feature[], wanted: Feature[]) =>
  wanted.filter(
    (feature) => !live.some((other) => sameFeature(feature, other)),
  );

/**
 * Returns the features of config if the group has them all. SageMaker can't
 * remove a feature that someone else added, so it is no change to undo.
 */
const observedFeatures = (live: Feature[], wanted: Feature[] | undefined) =>
  wanted && missingFeatures(live, wanted).length === 0 ? wanted : live;

/**
 * Returns the live settings of the stores that config sets. The key can't
 * change, and SageMaker can return another form of it, so it is as in config.
 */
function observedStores(live: Settings, params: Settings | undefined) {
  const SecurityConfig = params?.OnlineStoreConfig?.SecurityConfig;
  return observedSettings(
    ["OnlineStoreConfig", "ThroughputConfig"],
    live.OnlineStoreConfig && SecurityConfig
      ? {
          ...live,
          OnlineStoreConfig: { ...live.OnlineStoreConfig, SecurityConfig },
        }
      : live,
    params,
  );
}

/** Returns the changes that the group still needs, each as a request. */
function updates(live: Settings, patch: object, params: Settings) {
  const changes: [
    param: string,
    request: Omit<UpdateFeatureGroupInput, "FeatureGroupName">,
  ][] = [];
  const added = missingFeatures(
    live.FeatureDefinitions,
    params.FeatureDefinitions,
  );
  if ("FeatureDefinitions" in patch && added.length > 0) {
    changes.push(["FeatureDefinitions", { FeatureAdditions: added }]);
  }
  const differs = (param: "OnlineStoreConfig" | "ThroughputConfig") =>
    param in patch &&
    !sameValue(observedStores(live, params)[param], params[param]);
  if (differs("OnlineStoreConfig")) {
    const { TtlDuration, StorageType } = params.OnlineStoreConfig!;
    const current = live.OnlineStoreConfig?.StorageType;
    changes.push([
      "OnlineStoreConfig",
      {
        OnlineStoreConfig: {
          // An update that leaves it out could remove it.
          TtlDuration: TtlDuration ?? live.OnlineStoreConfig?.TtlDuration,
          // Sent only to migrate, because that can't be undone.
          ...(StorageType !== undefined &&
            StorageType !== current && { StorageType }),
        },
      },
    ]);
  }
  if (differs("ThroughputConfig")) {
    changes.push([
      "ThroughputConfig",
      { ThroughputConfig: params.ThroughputConfig },
    ]);
  }
  return changes;
}

/** Returns why deploy refuses the config, whatever the group is like. */
function invalidSettings({
  OnlineStoreConfig: online,
  ThroughputConfig: throughput,
}: Settings): string | undefined {
  if (
    online &&
    !isUnknownAfterApply(online) &&
    online.EnableOnlineStore !== true &&
    !isUnknownAfterApply(online.EnableOnlineStore) &&
    (online.TtlDuration ?? online.StorageType ?? online.SecurityConfig)
  ) {
    return "The online store is off without EnableOnlineStore: true, so remove the other members of OnlineStoreConfig.";
  }
  if (
    throughput &&
    !isUnknownAfterApply(throughput) &&
    throughput.ThroughputMode === "OnDemand" &&
    (throughput.ProvisionedReadCapacityUnits ??
      throughput.ProvisionedWriteCapacityUnits) !== undefined
  ) {
    return "ThroughputConfig has capacity units, but ThroughputMode is OnDemand. Remove the units.";
  }
  return undefined;
}

/** Returns why deploy refuses a change of the settings. */
function unsafeChange(
  previous: Partial<Settings>,
  desired: Settings,
): string | undefined {
  return (
    unsafeFeatures(previous.FeatureDefinitions, desired.FeatureDefinitions) ??
    unsafeOnlineStore(previous.OnlineStoreConfig, desired.OnlineStoreConfig) ??
    unsafeThroughput(previous.ThroughputConfig, desired.ThroughputConfig)
  );
}

/** Like `unsafeChange`, but ignores what only the live group sets. */
const unsafeLive = (live: Settings, desired: Settings) =>
  unsafeChange(
    {
      FeatureDefinitions: live.FeatureDefinitions,
      ...observedStores(live, desired),
    },
    desired,
  );

function removedFeature(
  previous: Feature[] | undefined,
  desired: Feature[],
): string | undefined {
  if (!previous || isUnknownAfterApply(previous)) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  const names = new Set(desired.map(({ FeatureName }) => FeatureName));
  // A name that isn't known yet could be the one that looks removed.
  if ([...names].some((name) => isUnknownAfterApply(name))) return undefined;
  const removed = previous.find(({ FeatureName }) => !names.has(FeatureName));
  return (
    removed &&
    `SageMaker can't remove the feature ${removed.FeatureName} from a feature group. Keep it in FeatureDefinitions.`
  );
}

function unsafeFeatures(
  previous: Feature[] | undefined,
  desired: Feature[],
): string | undefined {
  if (!previous || isUnknownAfterApply(previous)) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  for (const feature of previous) {
    const wanted = desired.find(
      ({ FeatureName }) => FeatureName === feature.FeatureName,
    );
    if (wanted && !sameFeature(feature, wanted)) {
      return `SageMaker can't change the type of the feature ${feature.FeatureName}. Set it back, or add a feature with another name.`;
    }
  }
  return undefined;
}

function unsafeOnlineStore(
  previous: Settings["OnlineStoreConfig"],
  desired: Settings["OnlineStoreConfig"],
): string | undefined {
  if (isUnknownAfterApply(previous) || isUnknownAfterApply(desired)) {
    return undefined;
  }
  if (
    Boolean(previous?.EnableOnlineStore) !== Boolean(desired?.EnableOnlineStore)
  ) {
    return fixedParam(KIND, "OnlineStoreConfig.EnableOnlineStore")();
  }
  const [key, newKey] = [
    previous?.SecurityConfig?.KmsKeyId,
    desired?.SecurityConfig?.KmsKeyId,
  ];
  if (
    newKey !== undefined &&
    key !== newKey &&
    !isUnknownAfterApply(key) &&
    !isUnknownAfterApply(newKey)
  ) {
    return fixedParam(KIND, "OnlineStoreConfig.SecurityConfig")();
  }
  const [type, newType] = [previous?.StorageType, desired?.StorageType];
  if (
    newType !== undefined &&
    newType !== type &&
    !((type ?? "Standard") === "Standard" && newType === "Standard_V2") &&
    !(type === undefined && newType === "Standard")
  ) {
    return "SageMaker can only migrate the online store from Standard to Standard_V2. Set OnlineStoreConfig.StorageType back.";
  }
  const removed = removedMember(previous, desired, "OnlineStoreConfig");
  if (!removed) return undefined;
  return removed.startsWith("OnlineStoreConfig.TtlDuration")
    ? "Deploy can't remove OnlineStoreConfig.TtlDuration. Set it to a long time, or remove it in SageMaker and then from your code."
    : keptSetting(removed);
}

function unsafeThroughput(
  previous: Settings["ThroughputConfig"],
  desired: Settings["ThroughputConfig"],
): string | undefined {
  // On-demand groups have no capacity units, so the units can go.
  if (
    desired &&
    !isUnknownAfterApply(desired) &&
    desired.ThroughputMode === "OnDemand"
  ) {
    return undefined;
  }
  const removed = removedMember(previous, desired, "ThroughputConfig");
  return removed && keptSetting(removed);
}
