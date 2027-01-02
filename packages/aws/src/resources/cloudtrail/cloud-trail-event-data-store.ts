// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  CreateEventDataStoreInput,
  GetEventDataStoreOutput,
} from "@notation/blueprints-aws-cloudtrail";
import { cloudTrailClient } from "src/resources/cloudtrail/client";
import { orMissing, removedParam } from "src/resources/utils/calls";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import {
  advancedEventSelectorsValue,
  change,
  create,
  kmsKeyArnValue,
  readOrMissing,
  readTags,
  remove,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "cloudtrail",
    () => import("@notation/blueprints-aws-cloudtrail/event-data-store"),
  )
).values;

const NAME = "CloudTrailEventDataStore";

type AdvancedEventSelectors = v.InferOutput<typeof advancedEventSelectorsValue>;

export type CloudTrailEventDataStoreKey = {
  EventDataStoreArn: string;
};

export type CloudTrailEventDataStoreCreateParams = {
  Name: string;
  AdvancedEventSelectors?: AdvancedEventSelectors;
  MultiRegionEnabled?: boolean;
  OrganizationEnabled?: boolean;
  RetentionPeriod?: number;
  DeleteOlderEvents?: boolean;
  TerminationProtectionEnabled?: boolean;
  KmsKeyId?: string;
  StartIngestion?: boolean;
  BillingMode?: (typeof values)["BillingMode"][number];
  FederationRoleArn?: string;
  TagsList?: Tags;
};

export type CloudTrailEventDataStoreUpdateParams =
  CloudTrailEventDataStoreCreateParams;

export type CloudTrailEventDataStoreReadResult = {};

export type CloudTrailEventDataStoreSchema = {
  Key: CloudTrailEventDataStoreKey;
  CreateParams: CloudTrailEventDataStoreCreateParams;
  UpdateParams: CloudTrailEventDataStoreUpdateParams;
  ReadResult: CloudTrailEventDataStoreReadResult;
};

const cloudTrailEventDataStore = resource<CloudTrailEventDataStoreSchema>({
  type: "aws/cloudtrail/CloudTrailEventDataStore",
  provider: "@notation/aws/resources/cloudtrail",
  deletes: "stored events",
  untested: true,
});

const cloudTrailEventDataStoreItems = {
  /** The ARN of the event data store. */
  EventDataStoreArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the event data store. It can change.
   *
   * Constraint: 3 to 128 characters, matching ^[a-zA-Z0-9._\-]+$
   */
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The events to store. */
  AdvancedEventSelectors: {
    propertyType: "param",
    presence: "optional",
    value: advancedEventSelectorsValue,
  },
  /** Whether to store events of all regions, or only of the current one. */
  MultiRegionEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether to store events of every account in the organization. Only its management account can change it. */
  OrganizationEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * How many days CloudTrail keeps an event. Deploy lowers it only with `DeleteOlderEvents`.
   *
   * Constraint: 7 to 3653, or to 2557 with `FIXED_RETENTION_PRICING`
   */
  RetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(7), v.maxValue(3653)),
  },
  /** Lets deploy lower `RetentionPeriod`, which deletes the events that are older. */
  DeleteOlderEvents: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * Whether AWS refuses to delete the store. Set it to `false` and deploy before you destroy the store.
   *
   * Default: `true`.
   */
  TerminationProtectionEnabled: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** The ARN of the KMS key that encrypts the events. You can add a key, but never change or remove it. */
  KmsKeyId: {
    propertyType: "param",
    presence: "optional",
    value: kmsKeyArnValue,
  },
  /**
   * Whether the store takes in new events.
   *
   * Default: `true`.
   */
  StartIngestion: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** How AWS bills the store. It can change to `EXTENDABLE_RETENTION_PRICING`, but not back. */
  BillingMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.BillingMode),
  },
  /** The role with which Athena can query the events. Without it, deploy doesn't turn on federation. */
  FederationRoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(3), v.maxLength(125)),
  },
  /**
   * The tags of the event data store.
   *
   * Constraint: keys 1 to 128 characters, values 1 to 256 characters
   *
   * Default: `{}`.
   */
  TagsList: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "AdvancedEventSelectors",
  "MultiRegionEnabled",
  "OrganizationEnabled",
  "RetentionPeriod",
  "BillingMode",
] as const;

/** The settings of UpdateEventDataStore, without the key. */
const SETTINGS = ["Name", ...KEPT, "TerminationProtectionEnabled"] as const;

const CHANGING = ["CREATED", "STARTING_INGESTION", "STOPPING_INGESTION"];

type Params = CloudTrailEventDataStoreUpdateParams;
type Store = GetEventDataStoreOutput;
type Context = ResourceOperationContext | undefined;

/**
 * Untested. Replacement is disabled. Keeps events in CloudTrail Lake, where you
 * can query them. Create fails if an event data store has the name. Deploy
 * never turns off termination protection to delete a store.
 *
 * Follows the blueprint `aws/cloudtrail/event-data-store` at version 1.0.0.
 */
export const CloudTrailEventDataStore = cloudTrailEventDataStore
  .defineSchema(cloudTrailEventDataStoreItems)
  .defineOperations({
    create: async (params, context) => {
      const arn = createdKey(context) ?? (await createStore(params));
      if (params.FederationRoleArn) {
        await finishCreate(NAME, arn, context, (current) =>
          setFederation(arn, params.FederationRoleArn, current),
        );
      }
      return { EventDataStoreArn: arn };
    },

    read: async (key, context, params) => {
      checkCreated(NAME, key.EventDataStoreArn);
      const store = await readStore(key.EventDataStoreArn);
      if (store.Status === "PENDING_DELETION") {
        // A new store with the name would hide that the events are about to go.
        throw new Error(
          `The event data store ${key.EventDataStoreArn} is being deleted. CloudTrail deletes its events seven days after the delete. To keep them, restore the store in CloudTrail and deploy again. To let them go, remove the resource from your code.`,
        );
      }
      if (isChanging(store, context) || isFederating(store)) {
        throw waiting(
          `the event data store ${key.EventDataStoreArn}, which is ${store.Status}`,
          context,
        );
      }
      return {
        ...key,
        Name: store.Name,
        ...observedSettings<Params>(
          [
            "MultiRegionEnabled",
            "OrganizationEnabled",
            "RetentionPeriod",
            "BillingMode",
            "KmsKeyId",
            "FederationRoleArn",
          ],
          {
            ...(store as Params),
            FederationRoleArn:
              store.FederationStatus === "ENABLED"
                ? store.FederationRoleArn
                : undefined,
          },
          params,
        ),
        ...(params?.AdvancedEventSelectors && {
          AdvancedEventSelectors: inConfigForm(
            params.AdvancedEventSelectors,
            store.AdvancedEventSelectors,
          ) as AdvancedEventSelectors,
        }),
        TerminationProtectionEnabled: store.TerminationProtectionEnabled,
        StartIngestion: observedIngestion(store, params),
        TagsList: await readTags(NAME, key.EventDataStoreArn),
      };
    },

    update: async (
      { EventDataStoreArn: arn },
      patch,
      params,
      _state,
      context,
    ) =>
      keepContext(context, async () => {
        if (!context?.updated) await updateStore(arn, patch, params);
        const updated = { ...context, updated: true };
        if ("StartIngestion" in patch && !context?.ingestionSet) {
          await setIngestion(arn, params.StartIngestion ?? true, updated);
        }
        if ("FederationRoleArn" in patch) {
          await setFederation(arn, params.FederationRoleArn, {
            ...updated,
            ingestionSet: true,
          });
        }
      }),

    delete: async ({ EventDataStoreArn: arn }, state, context) =>
      keepContext(context, async () => {
        const store = await orMissing(readStore(arn));
        if (!store || store.Status === "PENDING_DELETION") return;
        if (context?.deleted) {
          throw waiting(`CloudTrail to delete ${arn}`, context);
        }
        if (store.TerminationProtectionEnabled) {
          throw new ResourceDeletionRefusedError(
            `The event data store ${arn} has termination protection. Set TerminationProtectionEnabled to false and deploy, then delete the store.`,
          );
        }
        // Federation that someone else turned on stays, and AWS then refuses.
        if (state?.FederationRoleArn) {
          await setFederation(arn, undefined, context);
        }
        await deleteStore(arn);
        throw waiting(`CloudTrail to delete ${arn}`, context, {
          deleted: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) return `Replacing this ${NAME} would delete its events.`;
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return rejected(previous, desired);
    },
  });

export type CloudTrailEventDataStoreInstance = InstanceType<
  typeof CloudTrailEventDataStore
>;

/**
 * Why deploy doesn't make a change. `previous` is the recorded config at plan,
 * and the live store at deploy.
 */
function rejected(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const removed = removedParam(previous, desired, KEPT);
  if (removed) {
    return `AWS doesn't document how an update removes ${removed} from an event data store. Set the value that you want instead.`;
  }
  const { RetentionPeriod, KmsKeyId, BillingMode } = previous;
  if (
    typeof RetentionPeriod === "number" &&
    typeof desired.RetentionPeriod === "number" &&
    desired.RetentionPeriod < RetentionPeriod &&
    desired.DeleteOlderEvents !== true
  ) {
    return `Lowering RetentionPeriod from ${RetentionPeriod} to ${desired.RetentionPeriod} days deletes every event that is older. Set DeleteOlderEvents to true as well if you want that.`;
  }
  if (
    typeof KmsKeyId === "string" &&
    !isUnknownAfterApply(desired.KmsKeyId) &&
    desired.KmsKeyId !== KmsKeyId
  ) {
    return `CloudTrail can't change or remove the KMS key of an event data store. Set KmsKeyId to ${KmsKeyId}.`;
  }
  return BillingMode === "EXTENDABLE_RETENTION_PRICING" &&
    desired.BillingMode === "FIXED_RETENTION_PRICING"
    ? "CloudTrail can't change BillingMode from EXTENDABLE_RETENTION_PRICING to FIXED_RETENTION_PRICING. Create another event data store for that."
    : undefined;
}

async function createStore(
  params: CloudTrailEventDataStoreCreateParams,
): Promise<string> {
  const request: CreateEventDataStoreInput = {
    Name: params.Name,
    AdvancedEventSelectors: params.AdvancedEventSelectors,
    MultiRegionEnabled: params.MultiRegionEnabled,
    OrganizationEnabled: params.OrganizationEnabled,
    RetentionPeriod: params.RetentionPeriod,
    TerminationProtectionEnabled: params.TerminationProtectionEnabled ?? true,
    TagsList: tagList(params.TagsList, "Key", "Value"),
    KmsKeyId: params.KmsKeyId,
    StartIngestion: params.StartIngestion,
    BillingMode: params.BillingMode,
  };
  const output = await create("event data store", params.Name, () =>
    cloudTrailClient().createEventDataStore(request),
  );
  if (!output.EventDataStoreArn) {
    throw new Error(
      "CreateEventDataStore returned no EventDataStoreArn. Check your account before you deploy again.",
    );
  }
  return output.EventDataStoreArn;
}

const readStore = (EventDataStore: string): Promise<Store> =>
  readOrMissing(NAME, () =>
    cloudTrailClient().getEventDataStore({ EventDataStore }),
  );

/** A store of events from outside AWS might stay CREATED, so that says nothing. */
function observedIngestion(store: Store, params: Params | undefined) {
  if (store.Status === "CREATED") return params?.StartIngestion;
  return (
    store.Status !== "STOPPED_INGESTION" &&
    store.Status !== "STOPPING_INGESTION"
  );
}

/**
 * Whether CloudTrail still sets the store up. A store of events from outside
 * AWS might stay CREATED, so that only counts for the first few reads.
 */
const isChanging = ({ Status }: Store, context: Context) =>
  Status !== undefined &&
  CHANGING.includes(Status) &&
  (Status !== "CREATED" || Number(context?.waits ?? 0) < CREATED_READS);

const CREATED_READS = 4;

const isFederating = ({ FederationStatus }: Store) =>
  FederationStatus === "ENABLING" || FederationStatus === "DISABLING";

async function updateStore(
  arn: string,
  patch: object,
  params: Params,
): Promise<void> {
  if (SETTINGS.some((name) => name in patch) || "KmsKeyId" in patch) {
    const live = await readStore(arn);
    // A setting in the patch that config leaves out is one that it had before.
    const before: Partial<Params> = {
      RetentionPeriod: live.RetentionPeriod,
      BillingMode: live.BillingMode as Params["BillingMode"],
      KmsKeyId: "KmsKeyId" in patch ? live.KmsKeyId : undefined,
    };
    const removed = Object.fromEntries(
      KEPT.filter((name) => name in patch).map((name) => [name, true]),
    );
    const reason =
      rejected(removed, params) ??
      rejected(before, {
        ...params,
        RetentionPeriod: params.RetentionPeriod ?? live.RetentionPeriod,
        BillingMode: params.BillingMode ?? before.BillingMode,
      });
    if (reason) throw new Error(`Can't update ${arn}. ${reason}`);
    await change(() =>
      cloudTrailClient().updateEventDataStore({
        EventDataStore: arn,
        // AWS doesn't say what an update does to a setting that it leaves out.
        // So this sends back the live value of what the config doesn't set.
        Name: params.Name,
        AdvancedEventSelectors:
          params.AdvancedEventSelectors ?? live.AdvancedEventSelectors,
        MultiRegionEnabled:
          params.MultiRegionEnabled ?? live.MultiRegionEnabled,
        OrganizationEnabled:
          params.OrganizationEnabled ?? live.OrganizationEnabled,
        RetentionPeriod: params.RetentionPeriod ?? live.RetentionPeriod,
        TerminationProtectionEnabled:
          params.TerminationProtectionEnabled ?? true,
        BillingMode: params.BillingMode ?? live.BillingMode,
        // The key can't change, so this only adds one.
        KmsKeyId: live.KmsKeyId ? undefined : params.KmsKeyId,
      }),
    );
  }
  if ("TagsList" in patch) await setTags(NAME, arn, params.TagsList ?? {});
}

/** Starts or stops ingestion once, then waits until it has an effect. */
async function setIngestion(
  arn: string,
  wanted: boolean,
  context: Context,
): Promise<void> {
  const store = await readStore(arn);
  if (store.Status === (wanted ? "ENABLED" : "STOPPED_INGESTION")) return;
  const client = cloudTrailClient();
  const changing = isChanging(store, context);
  if (!changing && !context?.ingestionSent) {
    await change(() =>
      wanted
        ? client.startEventDataStoreIngestion({ EventDataStore: arn })
        : client.stopEventDataStoreIngestion({ EventDataStore: arn }),
    );
  }
  throw waiting(
    `CloudTrail to ${wanted ? "start" : "stop"} the ingestion of ${arn}`,
    context,
    changing ? {} : { ingestionSent: true },
  );
}

/**
 * Turns federation on with a role, or off without one. Another role needs both.
 * The context has the last call, so that a slow status doesn't repeat it.
 */
async function setFederation(
  arn: string,
  role: string | undefined,
  context: Context,
): Promise<void> {
  const store = await readStore(arn);
  const live =
    store.FederationStatus === "ENABLED" ? store.FederationRoleArn : undefined;
  const settling =
    isFederating(store) ||
    (store.Status === "CREATED" && isChanging(store, context));
  if (!settling && live === role) return;
  const call = live ? "disable" : "enable";
  const wait = (sent: ResourceOperationContext) =>
    waiting(`CloudTrail to change the federation of ${arn}`, context, sent);
  if (settling || context?.federation === call) throw wait({});
  const client = cloudTrailClient();
  await change<unknown>(() =>
    live || !role
      ? client.disableFederation({ EventDataStore: arn })
      : client.enableFederation({
          EventDataStore: arn,
          FederationRoleArn: role,
        }),
  );
  throw wait({ federation: call });
}

async function deleteStore(arn: string): Promise<void> {
  try {
    await remove(() =>
      cloudTrailClient().deleteEventDataStore({ EventDataStore: arn }),
    );
  } catch (error) {
    if (matchError(error)?.kind !== "refused") throw error;
    throw new ResourceDeletionRefusedError(
      `CloudTrail refused to delete the event data store ${arn}: ${(error as Error).message} Remove the channels that use it, turn off its federation and wait for its imports, then try again.`,
      { cause: error },
    );
  }
}
