// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
} from "@notation/resource";
import { scrubError, valueScrubber } from "@notation/utils";
import type {
  CreateWorkGroupInput,
  GetWorkGroupOutput,
  UpdateWorkGroupInput,
} from "@notation/blueprints-aws-athena";
import { configureNew } from "src/resources/utils/configure-new";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { athenaClient } from "./client";
import { find, found, isMissing, readTags, setTags } from "./shared";

const values = (
  await optionalPackage(
    "athena",
    () => import("@notation/blueprints-aws-athena/workgroup"),
  )
).values;

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const units = v.optional(v.pipe(v.string(), v.regex(/^\d+$/)));

const settings = {
  ResultConfiguration: v.strictObject({
    /** Such as `s3://shop-queries/results/`. */
    OutputLocation: v.optional(v.pipe(v.string(), v.startsWith("s3://"))),
    EncryptionConfiguration: v.optional(
      v.strictObject({
        EncryptionOption: v.picklist(
          values[
            "Configuration.ResultConfiguration.EncryptionConfiguration.EncryptionOption"
          ],
        ),
        /** For `SSE_KMS` and `CSE_KMS`. */
        KmsKey: v.optional(v.string()),
      }),
    ),
    /** The account that must own the bucket. */
    ExpectedBucketOwner: v.optional(
      v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected an account ID")),
    ),
    AclConfiguration: v.optional(
      v.strictObject({
        S3AclOption: v.picklist(
          values[
            "Configuration.ResultConfiguration.AclConfiguration.S3AclOption"
          ],
        ),
      }),
    ),
  }),
  ManagedQueryResultsConfiguration: v.strictObject({
    Enabled: v.boolean(),
    EncryptionConfiguration: v.optional(v.strictObject({ KmsKey: v.string() })),
  }),
  EngineVersion: v.strictObject({
    /** `AUTO`, or a version such as `Athena engine version 3`. */
    SelectedEngineVersion: v.pipe(v.string(), v.minLength(1)),
  }),
  MonitoringConfiguration: v.strictObject({
    CloudWatchLoggingConfiguration: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        LogGroup: v.optional(v.string()),
        LogStreamNamePrefix: v.optional(v.string()),
        /** The levels of each type of Spark log. */
        LogTypes: v.optional(v.record(v.string(), v.array(v.string()))),
      }),
    ),
    ManagedLoggingConfiguration: v.optional(
      v.strictObject({ Enabled: v.boolean(), KmsKey: v.optional(v.string()) }),
    ),
    S3LoggingConfiguration: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        KmsKey: v.optional(v.string()),
        LogLocation: v.optional(v.string()),
      }),
    ),
  }),
  EngineConfiguration: v.strictObject({
    CoordinatorDpuSize: v.optional(whole(1, 1)),
    MaxConcurrentDpus: v.optional(whole(2, 5_000)),
    DefaultExecutorDpuSize: v.optional(whole(1, 1)),
    // Any other classification can hold a Spark property with a secret.
    Classifications: v.optional(
      v.pipe(
        v.array(
          v.strictObject({
            Name: v.literal("athena-query-engine-properties"),
            /** The units of a query that uses a capacity reservation. */
            Properties: v.strictObject({
              "min-dpu-count": units,
              "max-dpu-count": units,
            }),
          }),
        ),
        v.maxLength(1),
      ),
    ),
  }),
  CustomerContentEncryptionConfiguration: v.strictObject({
    KmsKey: v.string(),
  }),
  QueryResultsS3AccessGrantsConfiguration: v.strictObject({
    EnableS3AccessGrants: v.boolean(),
    CreateUserLevelPrefix: v.optional(v.boolean()),
    AuthenticationType: v.picklist(
      values[
        "Configuration.QueryResultsS3AccessGrantsConfiguration.AuthenticationType"
      ],
    ),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

/** The members of the workgroup's configuration that an update can change. */
type Configuration = {
  ResultConfiguration?: Setting<"ResultConfiguration">;
  ManagedQueryResultsConfiguration?: Setting<"ManagedQueryResultsConfiguration">;
  EnforceWorkGroupConfiguration?: boolean;
  PublishCloudWatchMetricsEnabled?: boolean;
  BytesScannedCutoffPerQuery?: number;
  RequesterPaysEnabled?: boolean;
  EngineVersion?: Setting<"EngineVersion">;
  ExecutionRole?: string;
  MonitoringConfiguration?: Setting<"MonitoringConfiguration">;
  EngineConfiguration?: Setting<"EngineConfiguration">;
  CustomerContentEncryptionConfiguration?: Setting<"CustomerContentEncryptionConfiguration">;
  EnableMinimumEncryptionConfiguration?: boolean;
  QueryResultsS3AccessGrantsConfiguration?: Setting<"QueryResultsS3AccessGrantsConfiguration">;
};

export type AthenaWorkGroupUpdateParams = Configuration & {
  Description?: string;
  State?: (typeof values)["State"][number];
  RecursiveDeleteOption?: boolean;
  Tags?: Tags;
};

const identityCenterConfiguration = v.strictObject({
  EnableIdentityCenter: v.boolean(),
  IdentityCenterInstanceArn: v.optional(v.string()),
});

export type AthenaWorkGroupCreateParams = AthenaWorkGroupUpdateParams & {
  Name: string;
  IdentityCenterConfiguration?: v.InferOutput<
    typeof identityCenterConfiguration
  >;
};

export type AthenaWorkGroupSchema = {
  Key: { Name: string };
  CreateParams: AthenaWorkGroupCreateParams;
  UpdateParams: AthenaWorkGroupUpdateParams;
  ReadResult: {};
};

const athenaWorkGroup = resource<AthenaWorkGroupSchema>({
  type: "aws/athena/AthenaWorkGroup",
  provider: "@notation/aws/resources/athena",
  // Without the option, Athena deletes only an empty workgroup.
  deletes: ({ RecursiveDeleteOption }) =>
    RecursiveDeleteOption
      ? "saved queries, query history and notebooks"
      : false,
  untested: true,
  requireCreateResult: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const flag = { ...optional, value: v.boolean() } as const;

const athenaWorkGroupSchema = athenaWorkGroup.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9._-]{1,128}$/,
        "Expected 1 to 128 letters, digits and . _ -",
      ),
    ),
  },
  Description: {
    ...optional,
    value: v.pipe(v.string(), v.maxLength(1024)),
  },
  /** `DISABLED` stops new queries. */
  State: { ...optional, value: v.picklist(values.State) },
  /** Where query results go in S3, and how they are encrypted. */
  ResultConfiguration: { ...optional, value: settings.ResultConfiguration },
  /** Keeps query results in Athena, without a bucket of yours. */
  ManagedQueryResultsConfiguration: {
    ...optional,
    value: settings.ManagedQueryResultsConfiguration,
  },
  /** Whether these settings override those of a client. Athena's default is true. */
  EnforceWorkGroupConfiguration: flag,
  PublishCloudWatchMetricsEnabled: flag,
  /** Athena cancels a query that scans more bytes than this. */
  BytesScannedCutoffPerQuery: {
    ...optional,
    value: whole(10_000_000, Number.MAX_SAFE_INTEGER),
  },
  /** Whether queries can read buckets for which the requester pays. */
  RequesterPaysEnabled: flag,
  EngineVersion: { ...optional, value: settings.EngineVersion },
  /** The role of Spark sessions and of IAM Identity Center users. */
  ExecutionRole: { ...optional, value: v.string() },
  /** Where the logs of Spark go. */
  MonitoringConfiguration: {
    ...optional,
    value: settings.MonitoringConfiguration,
  },
  EngineConfiguration: { ...optional, value: settings.EngineConfiguration },
  /** The key for the data that Athena stores for Spark. */
  CustomerContentEncryptionConfiguration: {
    ...optional,
    value: settings.CustomerContentEncryptionConfiguration,
  },
  /** Whether results in S3 are always encrypted at least with `SSE_S3`. */
  EnableMinimumEncryptionConfiguration: flag,
  QueryResultsS3AccessGrantsConfiguration: {
    ...optional,
    value: settings.QueryResultsS3AccessGrantsConfiguration,
  },
  /** Lets people sign in with IAM Identity Center. It can't change later. */
  IdentityCenterConfiguration: {
    ...optional,
    immutable: true,
    value: identityCenterConfiguration,
    rejectReplace: () =>
      "Athena sets IdentityCenterConfiguration only when it creates a workgroup, and a new workgroup would lose the queries in this one. Set it back, or declare another workgroup with its own ID and name.",
  },
  /** Whether a delete also deletes the queries and notebooks in the workgroup. */
  RecursiveDeleteOption: flag,
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const);

const CONFIGURATION = [
  "ResultConfiguration",
  "ManagedQueryResultsConfiguration",
  "EnforceWorkGroupConfiguration",
  "PublishCloudWatchMetricsEnabled",
  "BytesScannedCutoffPerQuery",
  "RequesterPaysEnabled",
  "EngineVersion",
  "ExecutionRole",
  "MonitoringConfiguration",
  "EngineConfiguration",
  "CustomerContentEncryptionConfiguration",
  "EnableMinimumEncryptionConfiguration",
  "QueryResultsS3AccessGrantsConfiguration",
] as const satisfies readonly (keyof Configuration)[];

const OBSERVED = ["Description", "State", ...CONFIGURATION] as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "ExecutionRole",
  "MonitoringConfiguration",
  "QueryResultsS3AccessGrantsConfiguration",
] as const;

const NAME = "AthenaWorkGroup";

/**
 * Untested. Replacement is disabled. The settings of a group of Athena users:
 * where results go, what a query may scan, and the engine. Create fails when a
 * workgroup has the name, and deploy doesn't take it over. Delete succeeds when
 * the workgroup is already gone, and fails while it has queries, unless
 * RecursiveDeleteOption is true.
 *
 * Follows the blueprint `aws/athena/workgroup` at version 1.0.0.
 */
export const AthenaWorkGroup = athenaWorkGroupSchema.defineOperations({
  create: async (params, context) => {
    const { Name } = params;
    if (!context?.created) await createWorkGroup(params);
    // CreateWorkGroup takes no state.
    if (params.State !== "DISABLED") return;
    const athena = athenaClient();
    await configureNew(
      `the workgroup ${Name}`,
      context,
      { created: true },
      {
        configure: () =>
          athena.updateWorkGroup({ WorkGroup: Name, State: "DISABLED" }),
        delete: () => athena.deleteWorkGroup({ WorkGroup: Name }),
      },
    );
  },

  // IdentityCenterConfiguration is left out, because it can't change.
  read: async ({ Name }, _context, params) => {
    const live = found(await findWorkGroup(Name), NAME);
    return {
      Name,
      ...observedSettings<AthenaWorkGroupUpdateParams>(
        OBSERVED,
        settingsOf(live, params),
        params,
      ),
      Tags: await readTags("workgroup", Name),
    };
  },

  // An update keeps each setting that it leaves out.
  update: async ({ Name }, patch, params, state) => {
    if (OBSERVED.some((name) => name in patch)) {
      const live = found(await findWorkGroup(Name), NAME);
      try {
        await athenaClient().updateWorkGroup({
          WorkGroup: Name,
          Description:
            "Description" in patch ? (params.Description ?? "") : undefined,
          // A new workgroup is enabled, so this removes the setting.
          State: "State" in patch ? (params.State ?? "ENABLED") : undefined,
          ConfigurationUpdates: configurationUpdates(
            patch,
            params,
            state,
            live.Configuration,
          ),
        });
      } catch (error) {
        // Athena can quote a Spark property that is sent back, and it can be a
        // secret.
        throw scrubError(
          mapToStandardError(error),
          valueScrubber(engineProperties(live.Configuration)),
        );
      }
    }
    if ("Tags" in patch) await setTags("workgroup", Name, params.Tags ?? {});
  },

  delete: async ({ Name }, { RecursiveDeleteOption = false }) => {
    try {
      await athenaClient().deleteWorkGroup({
        WorkGroup: Name,
        RecursiveDeleteOption,
      });
    } catch (error) {
      if (isMissing(error)) return;
      if (/is not empty/.test((error as Error).message)) {
        throw new ResourceDeletionRefusedError(
          `The workgroup ${Name} has saved queries, a query history or notebooks. To delete them too, set RecursiveDeleteOption to true and deploy, then delete the workgroup.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error);
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this AthenaWorkGroup would delete its saved queries, query history and notebooks.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    for (const name of KEPT) {
      const removed = removedMember(previous[name], desired[name], name);
      if (removed) return keptMessage(removed);
    }
    // An empty list removes the classification.
    const { Classifications: _, ...sizes } = previous.EngineConfiguration ?? {};
    const removed = removedMember(
      sizes,
      desired.EngineConfiguration ?? {},
      "EngineConfiguration",
    );
    return removed && keptMessage(removed);
  },
});

export type AthenaWorkGroupInstance = InstanceType<typeof AthenaWorkGroup>;

const keptMessage = (path: string) =>
  `Notation can't confirm that Athena removes ${path} from a workgroup, so the workgroup could keep it. Set it back or to another value, such as false for Enabled.`;

type LiveWorkGroup = NonNullable<GetWorkGroupOutput["WorkGroup"]>;
type LiveConfiguration = LiveWorkGroup["Configuration"];
type Updates = NonNullable<UpdateWorkGroupInput["ConfigurationUpdates"]>;

async function createWorkGroup(
  params: AthenaWorkGroupCreateParams,
): Promise<void> {
  const { Name } = params;
  if (await findWorkGroup(Name)) {
    throw new Error(
      `Athena already has a workgroup named ${Name}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`,
    );
  }
  const Configuration: Record<string, unknown> = {
    IdentityCenterConfiguration: params.IdentityCenterConfiguration,
  };
  for (const name of CONFIGURATION) Configuration[name] = params[name];
  try {
    await athenaClient().createWorkGroup({
      Name,
      Description: params.Description,
      Configuration: Configuration as CreateWorkGroupInput["Configuration"],
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
}

const RESULT_MEMBERS = [
  "OutputLocation",
  "EncryptionConfiguration",
  "ExpectedBucketOwner",
  "AclConfiguration",
] as const;

/**
 * Returns the request for the settings in the patch. Athena keeps a setting
 * that the request leaves out, and some need a flag that removes them. Deploy
 * removes only what the last deploy set.
 */
function configurationUpdates(
  patch: object,
  params: Configuration,
  previous: Configuration,
  live: LiveConfiguration,
): Updates | undefined {
  const changed = (name: keyof Configuration) => name in patch;
  const updates: Updates = {};
  if (changed("ResultConfiguration")) {
    const wanted = params.ResultConfiguration ?? {};
    const results: Record<string, unknown> = { ...wanted };
    for (const member of RESULT_MEMBERS) {
      if (
        wanted[member] === undefined &&
        previous.ResultConfiguration?.[member] !== undefined
      ) {
        results[`Remove${member}`] = true;
      }
    }
    updates.ResultConfigurationUpdates = results;
  }
  if (changed("ManagedQueryResultsConfiguration")) {
    const wanted = params.ManagedQueryResultsConfiguration;
    updates.ManagedQueryResultsConfigurationUpdates = {
      Enabled: false,
      ...wanted,
      ...(!wanted?.EncryptionConfiguration &&
        previous.ManagedQueryResultsConfiguration?.EncryptionConfiguration && {
          RemoveEncryptionConfiguration: true,
        }),
    };
  }
  if (changed("EnforceWorkGroupConfiguration")) {
    updates.EnforceWorkGroupConfiguration =
      params.EnforceWorkGroupConfiguration ?? true;
  }
  for (const name of [
    "PublishCloudWatchMetricsEnabled",
    "RequesterPaysEnabled",
    "EnableMinimumEncryptionConfiguration",
  ] as const) {
    if (changed(name)) updates[name] = params[name] ?? false;
  }
  if (changed("BytesScannedCutoffPerQuery")) {
    if (params.BytesScannedCutoffPerQuery === undefined) {
      updates.RemoveBytesScannedCutoffPerQuery = true;
    } else {
      updates.BytesScannedCutoffPerQuery = params.BytesScannedCutoffPerQuery;
    }
  }
  if (changed("CustomerContentEncryptionConfiguration")) {
    if (params.CustomerContentEncryptionConfiguration === undefined) {
      updates.RemoveCustomerContentEncryptionConfiguration = true;
    } else {
      updates.CustomerContentEncryptionConfiguration =
        params.CustomerContentEncryptionConfiguration;
    }
  }
  if (changed("EngineVersion")) {
    updates.EngineVersion = params.EngineVersion ?? {
      SelectedEngineVersion: "AUTO",
    };
  }
  if (changed("ExecutionRole")) updates.ExecutionRole = params.ExecutionRole;
  if (changed("QueryResultsS3AccessGrantsConfiguration")) {
    updates.QueryResultsS3AccessGrantsConfiguration =
      params.QueryResultsS3AccessGrantsConfiguration;
  }
  // It isn't known whether these two keep a member that is left out, so the
  // request also has the live ones.
  if (changed("MonitoringConfiguration")) {
    const wanted = params.MonitoringConfiguration ?? {};
    const current = live?.MonitoringConfiguration;
    const merged: Record<string, unknown> = { ...current };
    for (const [name, value] of Object.entries(wanted)) {
      merged[name] = { ...current?.[name as keyof typeof wanted], ...value };
    }
    updates.MonitoringConfiguration =
      merged as Updates["MonitoringConfiguration"];
  }
  if (changed("EngineConfiguration")) {
    const wanted = params.EngineConfiguration ?? {};
    const current = live?.EngineConfiguration;
    const removed = previous.EngineConfiguration?.Classifications ?? [];
    const ours = new Set(
      [...removed, ...(wanted.Classifications ?? [])].map(({ Name }) => Name),
    );
    updates.EngineConfiguration = {
      ...current,
      ...wanted,
      Classifications: [
        ...(wanted.Classifications ?? []),
        ...(current?.Classifications ?? []).filter(
          ({ Name }) => !ours.has(Name as never),
        ),
      ],
    };
  }
  return Object.keys(updates).length > 0 ? updates : undefined;
}

/**
 * Returns the live settings by the names of the params. Leaves out the
 * classifications of others, which can hold secrets.
 */
function settingsOf(
  live: LiveWorkGroup,
  params: Configuration | undefined,
): AthenaWorkGroupUpdateParams {
  const { Configuration: configuration, Description, State } = live;
  const engine = configuration?.EngineConfiguration;
  const names = new Set<string | undefined>(
    params?.EngineConfiguration?.Classifications?.map(({ Name }) => Name),
  );
  return {
    ...configuration,
    Description,
    State,
    EngineConfiguration: engine && {
      ...engine,
      Classifications: engine.Classifications?.filter(({ Name }) =>
        names.has(Name),
      ),
    },
    // The live objects have optional members that config requires.
  } as AthenaWorkGroupUpdateParams;
}

/** The values of the free-form engine properties. */
function engineProperties(configuration: LiveConfiguration): string[] {
  const engine = configuration?.EngineConfiguration;
  return [
    engine?.AdditionalConfigs,
    engine?.SparkProperties,
    ...(engine?.Classifications ?? []).map(({ Properties }) => Properties),
  ].flatMap((properties) => Object.values(properties ?? {}));
}

const findWorkGroup = async (
  WorkGroup: string,
): Promise<LiveWorkGroup | undefined> =>
  (await find(() => athenaClient().getWorkGroup({ WorkGroup })))?.WorkGroup;
