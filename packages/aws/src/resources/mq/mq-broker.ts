// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateBrokerInput,
  DescribeBrokerOutput,
  UpdateBrokerInput,
} from "@notation/blueprints-aws-mq";
import {
  isUnknownAfterApply,
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { mqClient } from "./client";

const values = (
  await optionalPackage(
    "mq",
    () => import("@notation/blueprints-aws-mq/broker"),
  )
).values;

const KIND = "MQBroker";

const settings = {
  Configuration: v.strictObject({
    Id: v.string(),
    Revision: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  }),
  EncryptionOptions: v.pipe(
    v.strictObject({
      UseAwsOwnedKey: v.boolean(),
      KmsKeyId: v.optional(v.string()),
    }),
    v.check(
      (options) => !(options.UseAwsOwnedKey && options.KmsKeyId),
      "KmsKeyId needs UseAwsOwnedKey to be false",
    ),
  ),
  LdapServerMetadata: v.strictObject({
    Hosts: v.pipe(v.array(v.string()), v.minLength(1)),
    RoleBase: v.string(),
    RoleName: v.optional(v.string()),
    RoleSearchMatching: v.string(),
    RoleSearchSubtree: v.optional(v.boolean()),
    ServiceAccountUsername: v.string(),
    UserBase: v.string(),
    UserRoleName: v.optional(v.string()),
    UserSearchMatching: v.string(),
    UserSearchSubtree: v.optional(v.boolean()),
  }),
  Logs: v.strictObject({
    General: v.optional(v.boolean()),
    /** Only for ActiveMQ. */
    Audit: v.optional(v.boolean()),
  }),
  MaintenanceWindowStartTime: v.strictObject({
    DayOfWeek: v.picklist(values["MaintenanceWindowStartTime.DayOfWeek"]),
    /** In 24 hours, such as `03:00`. */
    TimeOfDay: v.string(),
    TimeZone: v.optional(v.string()),
  }),
  InitialUser: v.strictObject({
    Username: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9._~-]{2,100}$/,
        "Expected 2 to 100 letters, digits, hyphens, periods, underscores or tildes",
      ),
    ),
    /** Only for ActiveMQ. */
    ConsoleAccess: v.optional(v.boolean()),
    /** Only for ActiveMQ. */
    Groups: v.optional(v.pipe(v.array(v.string()), v.maxLength(20))),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type MQBrokerUpdateParams = {
  HostInstanceType: string;
  EngineVersion?: string;
  AutoMinorVersionUpgrade?: boolean;
  Configuration?: Setting<"Configuration">;
  StorageSize?: number;
  AuthenticationStrategy?: (typeof values)["AuthenticationStrategy"][number];
  InitialUser?: Setting<"InitialUser">;
  InitialUserPassword?: string;
  LdapServerMetadata?: Setting<"LdapServerMetadata">;
  LdapServiceAccountPassword?: string;
  Logs?: Setting<"Logs">;
  MaintenanceWindowStartTime?: Setting<"MaintenanceWindowStartTime">;
  Tags?: Tags;
};

export type MQBrokerCreateParams = MQBrokerUpdateParams & {
  BrokerName: string;
  EngineType: (typeof values)["EngineType"][number];
  DeploymentMode: (typeof values)["DeploymentMode"][number];
  PubliclyAccessible: boolean;
  SubnetIds?: string[];
  SecurityGroups?: string[];
  StorageType?: (typeof values)["StorageType"][number];
  EncryptionOptions?: Setting<"EncryptionOptions">;
};

export type MQBrokerSchema = {
  Key: { BrokerId: string };
  CreateParams: MQBrokerCreateParams;
  UpdateParams: MQBrokerUpdateParams;
  ReadResult: {
    BrokerArn: string;
    BrokerInstances?: { ConsoleURL?: string; Endpoints?: string[] }[];
  };
};

const mqBroker = resource<MQBrokerSchema>({
  type: "aws/mq/MQBroker",
  provider: "@notation/aws/resources/mq",
  deletes: "messages, queues and users",
  requireCreateResult: true,
  untested: true,
  // The network interfaces of the broker use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const fixedParam = (name: string) => () =>
  `Amazon MQ uses ${name} only when it creates the broker, and a new broker would lose the messages, queues and users of this one. Set ${name} back, or declare another broker with its own ID and name.`;

const optional = { propertyType: "param", presence: "optional" } as const;
const required = { propertyType: "param", presence: "required" } as const;
const fixed = <Name extends string>(name: Name) =>
  ({ immutable: true, rejectReplace: fixedParam(name) }) as const;

const mqBrokerSchema = mqBroker.defineSchema({
  BrokerId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  BrokerName: {
    ...required,
    ...fixed("BrokerName"),
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9_-]{1,50}$/,
        "Expected 1 to 50 letters, digits, hyphens and underscores",
      ),
    ),
  },
  EngineType: {
    ...required,
    ...fixed("EngineType"),
    value: v.picklist(values.EngineType),
  },
  /** `CLUSTER_MULTI_AZ` is for RabbitMQ, `ACTIVE_STANDBY_MULTI_AZ` for ActiveMQ. */
  DeploymentMode: {
    ...required,
    ...fixed("DeploymentMode"),
    value: v.picklist(values.DeploymentMode),
  },
  /** Such as `mq.m7g.large`. */
  HostInstanceType: { ...required, value: v.pipe(v.string(), v.minLength(1)) },
  /** Whether the broker takes connections from outside its VPC. */
  PubliclyAccessible: {
    ...required,
    ...fixed("PubliclyAccessible"),
    value: v.boolean(),
  },
  /**
   * The version of the engine, such as `5.18`. Deploy ignores a newer version
   * than this, because Amazon MQ can install one.
   */
  EngineVersion: {
    ...optional,
    value: v.pipe(
      v.string(),
      v.regex(/^\d+(\.\d+)+$/, "Expected a version such as 5.18"),
    ),
  },
  AutoMinorVersionUpgrade: { ...optional, value: v.boolean(), default: true },
  /** The broker uses a new one after its next restart. */
  Configuration: { ...optional, value: settings.Configuration },
  SubnetIds: {
    ...optional,
    ...fixed("SubnetIds"),
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  SecurityGroups: {
    ...optional,
    ...fixed("SecurityGroups"),
    value: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(5)),
  },
  StorageType: {
    ...optional,
    ...fixed("StorageType"),
    value: v.picklist(values.StorageType),
  },
  /** In GB. Only for some clusters of RabbitMQ 4. */
  StorageSize: {
    ...optional,
    value: v.pipe(v.number(), v.integer(), v.minValue(5), v.multipleOf(5)),
  },
  EncryptionOptions: {
    ...optional,
    ...fixed("EncryptionOptions"),
    value: settings.EncryptionOptions,
  },
  AuthenticationStrategy: {
    ...optional,
    value: v.picklist(values.AuthenticationStrategy),
    default: "SIMPLE",
  },
  /** The user that the broker starts with. Declare other users as `MQUser`. */
  InitialUser: { ...optional, value: settings.InitialUser },
  /** The password of the initial user, as a credential. */
  InitialUserPassword: { ...optional, sensitive: true, value: v.string() },
  /** The directory that knows the users. Only for ActiveMQ. */
  LdapServerMetadata: { ...optional, value: settings.LdapServerMetadata },
  /** The password of `ServiceAccountUsername`, as a credential. */
  LdapServiceAccountPassword: {
    ...optional,
    sensitive: true,
    value: v.string(),
  },
  /** The logs to send to CloudWatch Logs. */
  Logs: { ...optional, value: settings.Logs },
  /** When Amazon MQ can restart the broker each week. */
  MaintenanceWindowStartTime: {
    ...optional,
    value: settings.MaintenanceWindowStartTime,
  },
  Tags: {
    ...optional,
    value: v.record(v.string(), v.string()),
    default: {},
  },
  BrokerArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The addresses of the web console and of each protocol. */
  BrokerInstances: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(
      v.object({
        ConsoleURL: v.optional(v.string()),
        Endpoints: v.optional(v.array(v.string())),
      }),
    ),
  },
} as const);

const PASSWORDS = [
  "InitialUserPassword",
  "LdapServiceAccountPassword",
] as const;

/** The settings that deploy compares only in the parts that config has. */
const OBSERVED = [
  "HostInstanceType",
  "EngineVersion",
  "Configuration",
  "LdapServerMetadata",
  "Logs",
  "MaintenanceWindowStartTime",
] as const;

/**
 * Untested. Replacement is disabled. A managed ActiveMQ or RabbitMQ broker. Most
 * changes wait for a restart, which deploy never makes. Deploy looks for a broker
 * with the name first, and refuses to take it over.
 *
 * Follows the blueprint `aws/mq/broker` at version 1.0.1.
 */
export const MQBroker = refuseCredentials(
  mqBrokerSchema.defineOperations({
    create: async (params) => {
      await refuseTakenName(params.BrokerName);
      const mq = mqClient();
      let output;
      try {
        output = await mq.createBroker(createRequest(params));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!output.BrokerId) {
        throw new Error(
          `Amazon MQ returned no ID for the new broker ${params.BrokerName}. Check Amazon MQ before you deploy again.`,
        );
      }
      return { BrokerId: output.BrokerId };
    },

    // The params that can't change are left out.
    read: async ({ BrokerId }, context, params) => {
      const live = await describe(BrokerId);
      checkSettled(live, context);
      return {
        BrokerId,
        ...observedSettings(OBSERVED, settingsOf(live, params), params),
        AutoMinorVersionUpgrade: live.AutoMinorVersionUpgrade ?? true,
        AuthenticationStrategy: strategyOf(live),
        // Amazon MQ only returns a size that isn't the default, so without one
        // deploy can't tell.
        ...(params?.StorageSize !== undefined && {
          StorageSize:
            live.PendingStorageSize || live.StorageSize || params.StorageSize,
        }),
        // An update gets the password only if the read differs from it.
        ...(params?.LdapServiceAccountPassword !== undefined && {
          LdapServiceAccountPassword: sameMetadata(params, metadataOf(live))
            ? params.LdapServiceAccountPassword
            : "",
        }),
        Tags: tagsOfMap(live.Tags),
        BrokerArn: live.BrokerArn!,
        BrokerInstances: live.BrokerInstances?.map(
          ({ ConsoleURL, Endpoints }) => ({ ConsoleURL, Endpoints }),
        ),
      };
    },

    update: async ({ BrokerId }, patch, params, state, context) =>
      keepContext(context, async () => {
        const mq = mqClient();
        const live = await describe(BrokerId);
        checkSettled(live, context);
        const request = updateRequest(live, patch, params);
        if (Object.keys(request).length > 0) {
          await change(() => mq.updateBroker({ BrokerId, ...request }));
        }
        const user = params.InitialUser;
        if (
          user &&
          ("InitialUser" in patch || "InitialUserPassword" in patch) &&
          live.EngineType === "ACTIVEMQ"
        ) {
          const unset = await unsetAccess(BrokerId, user, state.InitialUser);
          try {
            await change(() =>
              mq.updateUser({
                BrokerId,
                Username: user.Username,
                ConsoleAccess:
                  user.ConsoleAccess ?? unset.ConsoleAccess ?? false,
                Groups: user.Groups ?? unset.Groups ?? [],
                Password: params.InitialUserPassword,
              }),
            );
          } catch (error) {
            throw explainUnsetSettings(error, unset);
          }
        }
        if ("Tags" in patch) {
          const ResourceArn = tagTarget(live.BrokerArn, "ARN");
          await change(() =>
            replaceTags(tagsOfMap(live.Tags), params.Tags ?? {}, {
              untag: (TagKeys) => mq.deleteTags({ ResourceArn, TagKeys }),
              tag: (Tags) => mq.createTags({ ResourceArn, Tags }),
            }),
          );
        }
      }),

    delete: async ({ BrokerId }, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(describe(BrokerId));
        if (!live) return;
        const deleting =
          live.BrokerState === "DELETION_IN_PROGRESS" || context?.deleted;
        if (!deleting) {
          checkState(
            nameOf(live),
            live.BrokerState,
            { changing: CHANGING, failed: [] },
            context,
          );
          await remove(() => mqClient().deleteBroker({ BrokerId }));
        }
        throw waiting(`Amazon MQ to delete ${nameOf(live)}`, context, {
          deleted: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing the broker would delete its messages, queues and users. Declare another broker with its own ID and name, move your applications to it, and then remove this one.";
      }
      if (!desired) return undefined;
      return rejectUserChange(previous, desired) ?? removal(previous, desired);
    },

    deriveParams: ({ config }) => {
      checkConfig(config);
      return {};
    },
  }),
  {
    allowed: PASSWORDS,
    reason: "Only InitialUserPassword and LdapServiceAccountPassword take one.",
  },
);

export type MQBrokerInstance = InstanceType<typeof MQBroker>;

type Params = MQBrokerUpdateParams;
type Live = DescribeBrokerOutput;
type Context = ResourceOperationContext | undefined;

const CHANGING = ["CREATION_IN_PROGRESS", "REBOOT_IN_PROGRESS"];

const nameOf = (live: Live) => `the broker ${live.BrokerName}`;

function checkConfig(config: Partial<MQBrokerCreateParams>): void {
  for (const name of PASSWORDS) refusePlainSecret(config, name);
  const pairs = [
    ["InitialUser", "InitialUserPassword"],
    ["LdapServerMetadata", "LdapServiceAccountPassword"],
  ] as const;
  for (const [name, password] of pairs) {
    if (isSet(config, name) !== isSet(config, password)) {
      throw new Error(`Set ${name} and ${password} together.`);
    }
  }
  const strategy = knownValue(config, "AuthenticationStrategy");
  if (strategy === "LDAP" && !isSet(config, "LdapServerMetadata")) {
    throw new Error(
      "The AuthenticationStrategy LDAP needs LdapServerMetadata.",
    );
  }
  if (knownValue(config, "EngineType") !== "RABBITMQ") return;
  if (isSet(config, "LdapServerMetadata")) {
    throw new Error(
      "LdapServerMetadata is only for ActiveMQ. Set up the directory in the configuration of a RabbitMQ broker.",
    );
  }
  const user = knownValue(config, "InitialUser");
  const other = (["ConsoleAccess", "Groups"] as const).find(
    (name) => user?.[name] !== undefined,
  );
  if (other) {
    throw new Error(`${other} of InitialUser is only for ActiveMQ.`);
  }
}

/** Why deploy can't change the user that the broker started with. */
function rejectUserChange(
  previous: Partial<MQBrokerCreateParams>,
  desired: Partial<MQBrokerCreateParams>,
): string | undefined {
  const before = previous.InitialUser;
  const after = desired.InitialUser;
  if (isUnknownAfterApply(after)) return undefined;
  if (before && !after) {
    return "Amazon MQ would keep the user in the broker. Keep InitialUser and its password in your code.";
  }
  if (!before && after) {
    return "Amazon MQ takes InitialUser only when it creates the broker. For ActiveMQ, declare an MQUser instead. For RabbitMQ, add the user in RabbitMQ.";
  }
  if (before?.Username !== after?.Username) {
    return fixedParam("InitialUser.Username")();
  }
  const password = desired.InitialUserPassword;
  return previous.EngineType === "RABBITMQ" &&
    password !== undefined &&
    !isUnknownAfterApply(password) &&
    !sameValue(previous.InitialUserPassword, password)
    ? "Amazon MQ can't change the password of a RabbitMQ user. Change it in RabbitMQ, and keep the first value in the credential source of InitialUserPassword. If you use an environment variable, set `track` of the source, so that deploy knows whether the value changed."
    : undefined;
}

/** Why deploy can't remove a setting from the config. */
function removal(
  previous: Partial<Params>,
  desired: Partial<Params>,
): string | undefined {
  const removed = OBSERVED.map((name) =>
    removedMember(previous[name], desired[name], name),
  ).find(Boolean);
  return removed
    ? `Amazon MQ doesn't say how to remove ${removed} from a broker. Set it to the value that you want instead of removing it.`
    : undefined;
}

type InitialUser = NonNullable<Params["InitialUser"]>;

/**
 * Returns what the user has of the settings that config leaves out, or nothing
 * of a setting that the last deploy had. A change that someone made waits for a
 * restart, so this takes the value that waits.
 */
async function unsetAccess(
  BrokerId: string,
  { Username, ConsoleAccess, Groups }: InitialUser,
  previous: Partial<InitialUser> | undefined,
): Promise<Pick<InitialUser, "ConsoleAccess" | "Groups">> {
  const kept = {
    ConsoleAccess: (ConsoleAccess ?? previous?.ConsoleAccess) === undefined,
    Groups: (Groups ?? previous?.Groups) === undefined,
  };
  if (!kept.ConsoleAccess && !kept.Groups) return {};
  const user = await change(() =>
    mqClient().describeUser({ BrokerId, Username }),
  );
  const live = user.Pending ?? user;
  return {
    ...(kept.ConsoleAccess && live.ConsoleAccess && { ConsoleAccess: true }),
    ...(kept.Groups && live.Groups?.length && { Groups: live.Groups }),
  };
}

async function describe(BrokerId: string): Promise<Live> {
  return readOrMissing(KIND, () => mqClient().describeBroker({ BrokerId }));
}

function checkSettled(live: Live, context: Context): void {
  if (live.BrokerState === "CREATION_FAILED") {
    const reasons = (live.ActionsRequired ?? [])
      .map(
        ({ ActionRequiredCode, ActionRequiredInfo }) =>
          `${ActionRequiredCode}: ${ActionRequiredInfo} `,
      )
      .join("");
    throw new Error(
      `Amazon MQ couldn't create ${nameOf(live)}. ${reasons}Correct the cause, and delete the broker in Amazon MQ, so that the next deploy creates it again.`,
    );
  }
  checkState(
    nameOf(live),
    live.BrokerState,
    { changing: [...CHANGING, "DELETION_IN_PROGRESS"], failed: [] },
    context,
  );
}

/** Compares versions such as `5.9` and `5.18.4` in the parts that both have. */
function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((text) => text.split(".").map(Number));
  const length = Math.min(left!.length, right!.length);
  for (let i = 0; i < length; i++) {
    if (left![i] !== right![i]) return left![i]! - right![i]!;
  }
  return 0;
}

const versionOf = (live: Live) =>
  live.PendingEngineVersion || live.EngineVersion;

const strategyOf = (live: Live) =>
  live.PendingAuthenticationStrategy ?? live.AuthenticationStrategy ?? "SIMPLE";

/**
 * Returns the live settings by the names of the params. A change that waits for
 * a restart counts as made, because deploy would otherwise send it each time.
 */
function settingsOf(live: Live, params: Partial<Params> | undefined): Params {
  const version = versionOf(live);
  const wanted = params?.EngineVersion;
  const logs = live.Logs;
  return {
    HostInstanceType: live.PendingHostInstanceType || live.HostInstanceType,
    EngineVersion:
      wanted && version && compareVersions(version, wanted) >= 0
        ? wanted
        : version,
    Configuration: live.Configurations?.Pending ?? live.Configurations?.Current,
    LdapServerMetadata: metadataOf(live),
    Logs: {
      General: logs?.Pending?.General ?? logs?.General,
      Audit: logs?.Pending?.Audit ?? logs?.Audit,
    },
    MaintenanceWindowStartTime: live.MaintenanceWindowStartTime,
  } as Params;
}

const metadataOf = (live: Live) =>
  live.PendingLdapServerMetadata ?? live.LdapServerMetadata;

const sameMetadata = (params: Partial<Params>, live: unknown) =>
  sameValue(
    observedSettings(
      ["LdapServerMetadata"],
      { LdapServerMetadata: live } as Params,
      params as Params,
    ).LdapServerMetadata,
    params.LdapServerMetadata,
  );

const createRequest = (params: MQBrokerCreateParams): CreateBrokerInput => ({
  // The client sends the same ID if it sends the request again, so that Amazon
  // MQ makes one broker.
  CreatorRequestId: randomUUID(),
  BrokerName: params.BrokerName,
  EngineType: params.EngineType,
  EngineVersion: params.EngineVersion,
  DeploymentMode: params.DeploymentMode,
  HostInstanceType: params.HostInstanceType,
  PubliclyAccessible: params.PubliclyAccessible,
  AutoMinorVersionUpgrade: params.AutoMinorVersionUpgrade ?? true,
  Configuration: params.Configuration,
  SubnetIds: params.SubnetIds,
  SecurityGroups: params.SecurityGroups,
  StorageType: params.StorageType,
  StorageSize: params.StorageSize,
  EncryptionOptions: params.EncryptionOptions,
  AuthenticationStrategy: params.AuthenticationStrategy ?? "SIMPLE",
  LdapServerMetadata: params.LdapServerMetadata && {
    ...params.LdapServerMetadata,
    ServiceAccountPassword: params.LdapServiceAccountPassword!,
  },
  Users: params.InitialUser && [
    { ...params.InitialUser, Password: params.InitialUserPassword! },
  ],
  Logs: params.Logs,
  MaintenanceWindowStartTime: params.MaintenanceWindowStartTime,
  Tags: tagMap(params.Tags),
});

/** Returns only what changes, because some changes need a restart. */
function updateRequest(
  live: Live,
  patch: object,
  params: Params,
): Omit<UpdateBrokerInput, "BrokerId"> {
  const request: Omit<UpdateBrokerInput, "BrokerId"> = {};
  for (const name of [
    "HostInstanceType",
    "Configuration",
    "MaintenanceWindowStartTime",
  ] as const) {
    if (name in patch && params[name] !== undefined) {
      Object.assign(request, { [name]: params[name] });
    }
  }
  const version = versionOf(live);
  if ("EngineVersion" in patch && params.EngineVersion) {
    if (version && compareVersions(params.EngineVersion, version) < 0) {
      throw new Error(
        `The broker ${live.BrokerName} runs the version ${version}, and deploy doesn't go back to ${params.EngineVersion}. Set EngineVersion to ${version}.`,
      );
    }
    request.EngineVersion = params.EngineVersion;
  }
  if ("AutoMinorVersionUpgrade" in patch) {
    request.AutoMinorVersionUpgrade = params.AutoMinorVersionUpgrade ?? true;
  }
  if ("Logs" in patch && params.Logs) {
    const { Logs } = settingsOf(live, params);
    request.Logs = {
      General: params.Logs.General ?? Logs?.General,
      Audit: params.Logs.Audit ?? Logs?.Audit,
    };
  }
  // 0 brings back the default size of the instance type.
  if ("StorageSize" in patch) request.StorageSize = params.StorageSize ?? 0;
  if ("AuthenticationStrategy" in patch) {
    request.AuthenticationStrategy = params.AuthenticationStrategy ?? "SIMPLE";
  }
  const password = params.LdapServiceAccountPassword;
  if (
    params.LdapServerMetadata &&
    ("LdapServerMetadata" in patch || password !== undefined)
  ) {
    if (password === undefined) {
      throw new Error(
        "Amazon MQ changes LdapServerMetadata only together with the password, and this deploy has no value for LdapServiceAccountPassword, because its credential didn't change. Give the source of the credential a new version in the same deploy, such as with a new `version`.",
      );
    }
    request.LdapServerMetadata = {
      // Amazon MQ doesn't say whether it keeps a member that is left out.
      ...metadataOf(live),
      ...params.LdapServerMetadata,
      ServiceAccountPassword: password,
    };
  }
  return request;
}

/** Names of brokers are unique in an account and a region. */
async function refuseTakenName(name: string): Promise<void> {
  const mq = mqClient();
  let found;
  try {
    found = await findEntry(
      async (NextToken) => {
        const page = await mq.listBrokers({ MaxResults: 100, NextToken });
        return { entries: page.BrokerSummaries, next: page.NextToken };
      },
      (broker) => [broker.BrokerName],
      [name],
    );
  } catch (error) {
    throw mapToStandardError(error, { known: matchError(error) });
  }
  if (found) {
    throw new Error(
      `A broker named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the broker. Check it in Amazon MQ, and delete it only if it is yours.`,
    );
  }
}
