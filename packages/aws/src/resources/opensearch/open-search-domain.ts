// Checking level: untested
import * as v from "valibot";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateDomainInput,
  DescribeDomainOutput,
  UpdateDomainConfigInput,
} from "@notation/blueprints-aws-opensearch";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { amazonOpenSearchServiceClient } from "./client";
import {
  knownMembers,
  settings,
  type Setting,
  type SettingName,
} from "./domain-settings";
import {
  messageOf,
  removedMessage,
  removedSetting,
  STALE_READS,
  waitsSince,
  withLive,
  type Context,
} from "./shared";

type OptionalSettings = { [Name in SettingName]?: Setting<Name> };

export type OpenSearchDomainKey = { DomainName: string };

export type OpenSearchDomainUpdateParams = OptionalSettings & {
  EngineVersion: string;
  MasterUserARN?: string;
  MasterUserName?: string;
  MasterUserPassword?: string;
  Tags?: Tags;
};

export type OpenSearchDomainCreateParams = OpenSearchDomainKey &
  OpenSearchDomainUpdateParams & { EngineMode?: "GENERAL" | "OPTIMIZED" };

export type OpenSearchDomainSchema = {
  Key: OpenSearchDomainKey;
  CreateParams: OpenSearchDomainCreateParams;
  UpdateParams: OpenSearchDomainUpdateParams;
  ReadResult: {
    Arn: string;
    DomainId: string;
    Endpoint: string;
    EndpointV2?: string;
    DomainEndpointV2HostedZoneId?: string;
  };
};

const openSearchDomain = resource<OpenSearchDomainSchema>({
  type: "aws/opensearch/OpenSearchDomain",
  provider: "@notation/aws/resources/opensearch",
  deletes: "indexes and documents",
  requireCreateResult: true,
  untested: true,
  // The network interfaces of a domain in a VPC use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const fixedParam = (name: string) => () =>
  `AWS can't change ${name} of a domain, and a new domain would lose the indexes and documents of this one. Set ${name} back, or declare another domain with its own ID and name.`;

const setting = <Name extends SettingName>(name: Name) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: settings[name],
  }) as const;

const openSearchDomainSchema = openSearchDomain.defineSchema({
  DomainName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.minLength(3),
      v.maxLength(28),
      v.regex(
        /^[a-z][a-z0-9-]+$/,
        "Expected lowercase letters, digits and hyphens, and a letter first",
      ),
    ),
    rejectReplace: fixedParam("DomainName"),
  },
  /** Such as `OpenSearch_2.19`. Deploy upgrades to a newer version. */
  EngineVersion: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(Elasticsearch_[0-9]|OpenSearch_[0-9]{1,2})\.[0-9]{1,2}$/,
        "Expected a version such as OpenSearch_2.19",
      ),
    ),
  },
  EngineMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(["GENERAL", "OPTIMIZED"]),
    rejectReplace: fixedParam("EngineMode"),
  },
  /** The data nodes, dedicated master nodes and warm nodes. */
  ClusterConfig: setting("ClusterConfig"),
  /** The disks of the data nodes. */
  EBSOptions: setting("EBSOptions"),
  /** The policy that says who can call the domain. */
  AccessPolicies: setting("AccessPolicies"),
  /** AWS can't change `dualstack` back to `ipv4`. */
  IPAddressType: setting("IPAddressType"),
  /** Only for Elasticsearch before 5.3. */
  SnapshotOptions: setting("SnapshotOptions"),
  /** Puts the domain in a VPC. Only a new domain can move in or out. */
  VPCOptions: setting("VPCOptions"),
  /** The sign-in to OpenSearch Dashboards with Amazon Cognito. */
  CognitoOptions: setting("CognitoOptions"),
  /** It can't be turned off, and its key can't change. */
  EncryptionAtRestOptions: setting("EncryptionAtRestOptions"),
  /** It can't be turned off. */
  NodeToNodeEncryptionOptions: setting("NodeToNodeEncryptionOptions"),
  AdvancedOptions: setting("AdvancedOptions"),
  /** The logs to send to CloudWatch Logs, by type. */
  LogPublishingOptions: setting("LogPublishingOptions"),
  CatalogOptions: setting("CatalogOptions"),
  /** HTTPS, the TLS policy and the domain name of your own. */
  DomainEndpointOptions: setting("DomainEndpointOptions"),
  /** Fine-grained access control. It can't be turned off. */
  AdvancedSecurityOptions: setting("AdvancedSecurityOptions"),
  /**
   * The ARN of the IAM user or role that is the master user. AWS never returns
   * the master user, so deploy can't see one that was changed outside it.
   */
  MasterUserARN: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The name of a master user in the internal user database. */
  MasterUserName: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  },
  /**
   * The password of `MasterUserName`, as a credential of another resource, such
   * as `password.credentials.value`. Deploy refuses plain text, because the
   * state would contain it.
   */
  MasterUserPassword: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.pipe(v.string(), v.minLength(8), v.maxLength(128)),
  },
  IdentityCenterOptions: setting("IdentityCenterOptions"),
  AutoTuneOptions: setting("AutoTuneOptions"),
  OffPeakWindowOptions: setting("OffPeakWindowOptions"),
  SoftwareUpdateOptions: setting("SoftwareUpdateOptions"),
  AIMLOptions: setting("AIMLOptions"),
  DeploymentStrategyOptions: setting("DeploymentStrategyOptions"),
  UseCase: setting("UseCase"),
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  Arn: { propertyType: "computed", presence: "required", value: v.string() },
  DomainId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The host name of the domain, without `https://`. */
  Endpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The host name for IPv4 and IPv6, if the domain is `dualstack`. */
  EndpointV2: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The hosted zone of `EndpointV2`, for an alias record. */
  DomainEndpointV2HostedZoneId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const SETTINGS = Object.keys(settings) as SettingName[];
const MASTER_USER = [
  "MasterUserARN",
  "MasterUserName",
  "MasterUserPassword",
] as const;

const OpenSearchDomainOperations = openSearchDomainSchema.defineOperations({
  create: async (params) => {
    if (await findDomain(params.DomainName)) {
      throw new Error(
        `Refusing to take over an existing OpenSearch domain named ${params.DomainName}. Choose another name. If an interrupted deploy made it and it has no data, delete it and deploy again.`,
      );
    }
    const client = amazonOpenSearchServiceClient();
    try {
      await client.createDomain(createRequest(params));
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, client.createDomain),
      });
    }
  },

  // EngineMode is left out, because it can't change. AWS never returns the
  // master user.
  read: async ({ DomainName }, context, params) => {
    const live = await readDomain(DomainName);
    // A software update by AWS changes no settings.
    if (statusOf(live) !== "UpdatingServiceSoftware") {
      checkSettled(live, context);
    }
    const Endpoint =
      live.Endpoint ??
      live.Endpoints?.vpc ??
      Object.values(live.Endpoints ?? {})[0];
    if (!Endpoint) {
      throw waitingLong(`the endpoint of the domain ${DomainName}`, context);
    }
    return {
      DomainName,
      EngineVersion: live.EngineVersion,
      ...observedSettings(
        SETTINGS,
        inFormOfConfig(await liveSettings(live, params), params),
        params,
      ),
      Tags: await readTags(live),
      Arn: live.ARN,
      DomainId: live.DomainId,
      Endpoint,
      EndpointV2: live.EndpointV2,
      DomainEndpointV2HostedZoneId: live.DomainEndpointV2HostedZoneId,
    };
  },

  update: async ({ DomainName }, patch, params, _state, context) =>
    keepContext(context, async () => {
      // A domain is active again after a failed change, so only the change
      // itself says whether it worked.
      if (typeof context?.changeId === "string") {
        await checkChange(DomainName, context.changeId, context);
      }
      const live = await readDomain(DomainName);
      checkSettled(live, context);
      const sent = (context?.sent ?? []) as string[];
      const current = await liveSettings(live, params);
      const upgrades =
        "EngineVersion" in patch && live.EngineVersion !== params.EngineVersion;
      if (sent.length === 0) {
        const unsafe =
          irreversibleChange(current, params, { isLive: true }) ??
          lossyChange(current, params, patch) ??
          (upgrades
            ? downgrade(live.EngineVersion, params.EngineVersion)
            : undefined) ??
          missingPassword(patch, params);
        if (unsafe) {
          throw new Error(`Can't update the domain ${DomainName}. ${unsafe}`);
        }
      }

      const client = amazonOpenSearchServiceClient();
      const request = updateRequest(live, current, patch, params);
      if (!sent.includes("settings") && Object.keys(request).length > 0) {
        let changeId: string | undefined;
        try {
          const output = await client.updateDomainConfig({
            ...request,
            DomainName,
          });
          changeId = output.DomainConfig?.ChangeProgressDetails?.ChangeId;
        } catch (error) {
          throw mapToStandardError(error);
        }
        throw waitingLong(`AWS to update the domain ${DomainName}`, context, {
          sent: [...sent, "settings"],
          changeId,
        });
      }

      if (upgrades) {
        const { EngineVersion } = params;
        if (sent.includes("version")) {
          await checkUpgrade(DomainName, EngineVersion, context);
        }
        try {
          await client.upgradeDomain({
            DomainName,
            TargetVersion: EngineVersion,
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
        throw waitingLong(
          `AWS to upgrade the domain ${DomainName} to ${EngineVersion}`,
          context,
          {
            sent: [...sent, "version"],
            changeId: undefined,
            sentAt: Number(context?.waits ?? 0),
          },
        );
      }

      if (!("Tags" in patch)) return;
      const ARN = tagTarget(live.ARN, "ARN");
      const tags = await readTags(live);
      try {
        await replaceTags(tags, params.Tags ?? {}, {
          untag: (TagKeys) => client.removeTags({ ARN, TagKeys }),
          tag: (wanted) =>
            client.addTags({
              ARN,
              TagList: tagList(wanted, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }),

  delete: async ({ DomainName }, _state, context) =>
    keepContext(context, async () => {
      const live = await findDomain(DomainName);
      if (!live) return;
      if (statusOf(live) !== "Deleting" && !context?.deleted) {
        const client = amazonOpenSearchServiceClient();
        try {
          await client.deleteDomain({ DomainName });
        } catch (error) {
          const known = matchError(error, client.deleteDomain);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
      }
      throw waitingLong(`AWS to delete the domain ${DomainName}`, context, {
        deleted: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this domain would delete its indexes and documents.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    const fixed = irreversibleChange(previous, desired);
    if (fixed) return fixed;
    for (const name of SETTINGS) {
      const removed = removedSetting(previous[name], desired[name], name);
      if (removed) return removedMessage(removed);
    }
    const isSet = (value: unknown) => value !== undefined && value !== null;
    if (
      MASTER_USER.some((name) => isSet(previous[name])) &&
      !MASTER_USER.some((name) => isSet(desired[name]))
    ) {
      return "AWS doesn't say how to remove the master user. Set another one instead.";
    }
    const { EngineVersion } = desired;
    if (isUnknownAfterApply(EngineVersion)) return undefined;
    return downgrade(previous.EngineVersion, EngineVersion);
  },

  // A credential is a getter here, and so is a value that deploy doesn't know
  // yet, so neither is read.
  deriveParams: ({ config }) => {
    const property = (name: string) =>
      Object.getOwnPropertyDescriptor(config, name);
    const has = (name: string) =>
      Boolean(property(name)?.get) || property(name)?.value !== undefined;
    if (property("MasterUserPassword")?.value !== undefined) {
      throw new Error(
        "MasterUserPassword must be a credential, such as the credentials.value of a secret. Notation would store plain text in its state.",
      );
    }
    if (has("MasterUserName") !== has("MasterUserPassword")) {
      throw new Error(
        "Set MasterUserName and MasterUserPassword together, or neither of them.",
      );
    }
    if (has("MasterUserARN") && has("MasterUserName")) {
      throw new Error(
        "Set either MasterUserARN, or MasterUserName and MasterUserPassword.",
      );
    }
    return {};
  },
});

/**
 * Untested. Replacement is disabled. An OpenSearch or Elasticsearch cluster with
 * its data. Create fails when a domain has the name, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/opensearch/domain` at version 1.0.0.
 */
export const OpenSearchDomain = refuseCredentials(OpenSearchDomainOperations, {
  reason:
    "Only MasterUserPassword takes one. Deploy has to send the other values again with later changes.",
  allowed: ["MasterUserPassword"],
});

export type OpenSearchDomainInstance = InstanceType<typeof OpenSearchDomain>;

type Params = OpenSearchDomainUpdateParams;
type LiveDomain = NonNullable<DescribeDomainOutput["DomainStatus"]>;

async function findDomain(DomainName: string): Promise<LiveDomain | undefined> {
  const client = amazonOpenSearchServiceClient();
  try {
    const { DomainStatus } = await client.describeDomain({ DomainName });
    if (!DomainStatus) {
      throw new Error(`AWS returned no status for the domain ${DomainName}`);
    }
    return DomainStatus;
  } catch (error) {
    const known = matchError(error, client.describeDomain);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readDomain(name: string): Promise<LiveDomain> {
  const live = await findDomain(name);
  if (!live) throw new ResourceNotFoundError("OpenSearchDomain was not found");
  return live;
}

async function readTags(live: LiveDomain): Promise<Tags> {
  const client = amazonOpenSearchServiceClient();
  try {
    const { TagList } = await client.listTags({
      ARN: tagTarget(live.ARN, "ARN"),
    });
    return tagsOfList(TagList, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const statusOf = (live: LiveDomain): string =>
  live.Deleted
    ? "Deleting"
    : (live.DomainProcessingStatus ??
      (live.Processing || live.UpgradeProcessing ? "Modifying" : "Active"));

function checkSettled(live: LiveDomain, context: Context): void {
  const status = statusOf(live);
  if (status === "Active") return;
  const change = live.ChangeProgressDetails;
  if (status === "Isolated" || change?.ConfigChangeStatus === NEEDS_USER) {
    throw new Error(
      `The domain ${live.DomainName} is ${status}. ${change?.Message ?? ""} Check it in OpenSearch Service before you deploy again.`,
    );
  }
  throw waitingLong(
    `the domain ${live.DomainName}, which is ${status}`,
    context,
  );
}

/** The state of a change that waits for a decision in OpenSearch Service. */
const NEEDS_USER = "PendingUserInput";

/** Waits for a change of settings, and throws the reasons if it failed. */
async function checkChange(
  DomainName: string,
  ChangeId: string,
  context: Context,
): Promise<void> {
  const client = amazonOpenSearchServiceClient();
  let change;
  try {
    change = (
      await client.describeDomainChangeProgress({ DomainName, ChangeId })
    ).ChangeProgressStatus;
  } catch (error) {
    const known = matchError(error, client.describeDomainChangeProgress);
    // The domain itself then says when it is ready.
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
  const status: string | undefined =
    change?.ConfigChangeStatus ?? change?.Status;
  if (!status || status === "Completed" || status === "COMPLETED") return;
  if (
    ["ValidationFailed", "Cancelled", "FAILED", NEEDS_USER].includes(status)
  ) {
    const reasons = (change?.ValidationFailures ?? []).map(
      ({ Code, Message }) => `${Code}: ${Message}`,
    );
    throw new Error(
      `AWS reports ${status} for the update of the domain ${DomainName}. ${reasons.join(" ")} ${status === NEEDS_USER ? "Decide about it in OpenSearch Service" : "Fix the cause"}, then deploy again.`,
    );
  }
  throw waitingLong(`AWS to update the domain ${DomainName}`, context);
}

/** Throws while the domain still has the version from before an upgrade. */
async function checkUpgrade(
  DomainName: string,
  version: string,
  context: Context,
): Promise<never> {
  const client = amazonOpenSearchServiceClient();
  let step;
  try {
    step = await client.getUpgradeStatus({ DomainName });
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, client.getUpgradeStatus),
    });
  }
  // The status can still be that of an earlier upgrade.
  if (
    step.StepStatus === "FAILED" &&
    waitsSince(context, "sentAt") > STALE_READS
  ) {
    throw new Error(
      `AWS couldn't upgrade the domain ${DomainName} to ${version}. The step ${step.UpgradeStep} failed. Look at the upgrade history in OpenSearch Service, fix the cause, then deploy again.`,
    );
  }
  throw waitingLong(
    `AWS to upgrade the domain ${DomainName} to ${version}`,
    context,
  );
}

/** Returns the live settings by the names of the params. */
async function liveSettings(
  live: LiveDomain,
  params: Partial<Params> | undefined,
): Promise<OptionalSettings> {
  const { AutoTuneOptions: _output, AccessPolicies, ...status } = live;
  let autoTune: unknown;
  if (params?.AutoTuneOptions) {
    // Only this call returns what the domain should do. The other one returns
    // what it does now.
    const client = amazonOpenSearchServiceClient();
    try {
      const { DomainConfig } = await client.describeDomainConfig({
        DomainName: live.DomainName!,
      });
      autoTune = DomainConfig?.AutoTuneOptions?.Options;
    } catch (error) {
      throw mapToStandardError(error);
    }
  }
  const all: Record<string, unknown> = {
    ...status,
    AccessPolicies: AccessPolicies ? parsePolicy(AccessPolicies) : undefined,
    AutoTuneOptions: autoTune,
  };
  return Object.fromEntries(
    SETTINGS.map((name) => [name, knownMembers(settings[name], all[name])]),
  );
}

function parsePolicy(text: string): BucketPolicyDocument {
  const document = JSON.parse(text);
  return { ...document, Statement: [document.Statement].flat() };
}

/**
 * Returns the live settings with the values of config where both mean the
 * same, and with those that AWS doesn't return.
 */
function inFormOfConfig(
  live: OptionalSettings,
  params: Partial<Params> | undefined,
): OptionalSettings {
  const key = params?.EncryptionAtRestOptions?.KmsKeyId;
  const saml = params?.AdvancedSecurityOptions?.SAMLOptions;
  const liveSaml = live.AdvancedSecurityOptions?.SAMLOptions;
  return {
    ...live,
    ...(live.AccessPolicies &&
      params?.AccessPolicies &&
      samePolicy(live.AccessPolicies, params.AccessPolicies) && {
        AccessPolicies: params.AccessPolicies,
      }),
    ...(live.EncryptionAtRestOptions &&
      sameKey(live.EncryptionAtRestOptions.KmsKeyId, key) && {
        EncryptionAtRestOptions: {
          ...live.EncryptionAtRestOptions,
          KmsKeyId: key,
        },
      }),
    ...(liveSaml &&
      saml && {
        AdvancedSecurityOptions: {
          ...live.AdvancedSecurityOptions!,
          SAMLOptions: {
            ...liveSaml,
            MasterUserName: saml.MasterUserName,
            MasterBackendRole: saml.MasterBackendRole,
          },
        },
      }),
  };
}

/** The config can have the ID of a key, and AWS can return its ARN. */
const sameKey = (a: string | undefined, b: string | undefined) => {
  const idOf = (key: string) => key.slice(key.lastIndexOf("/") + 1);
  if (!a || !b) return false;
  return a === b || ((!isArn(a) || !isArn(b)) && idOf(a) === idOf(b));
};
const isArn = (key: string) => key.startsWith("arn:");

const toDates = (options: Setting<"AutoTuneOptions">) => ({
  ...options,
  MaintenanceSchedules: options.MaintenanceSchedules?.map((schedule) => ({
    ...schedule,
    StartAt: new Date(schedule.StartAt),
  })),
});

const masterUser = (params: Partial<Params>) => ({
  MasterUserOptions: {
    MasterUserARN: params.MasterUserARN,
    MasterUserName: params.MasterUserName,
    MasterUserPassword: params.MasterUserPassword,
  },
});

/** Returns settings in the form of a request. */
const requestOf = ({
  AccessPolicies,
  AutoTuneOptions,
  ...others
}: OptionalSettings) => ({
  ...others,
  ...(AccessPolicies && { AccessPolicies: JSON.stringify(AccessPolicies) }),
  ...(AutoTuneOptions && { AutoTuneOptions: toDates(AutoTuneOptions) }),
});

const settingsOf = (params: Partial<Params>): OptionalSettings =>
  Object.fromEntries(
    SETTINGS.flatMap((name) =>
      params[name] === undefined ? [] : [[name, params[name]]],
    ),
  );

const createRequest = (
  params: OpenSearchDomainCreateParams,
): CreateDomainInput => ({
  ...requestOf(settingsOf(params)),
  DomainName: params.DomainName,
  EngineVersion: params.EngineVersion,
  EngineMode: params.EngineMode,
  TagList: tagList(params.Tags, "Key", "Value"),
  ...(MASTER_USER.some((name) => params[name] !== undefined) && {
    AdvancedSecurityOptions: {
      ...params.AdvancedSecurityOptions,
      ...masterUser(params),
    },
  }),
});

/**
 * Returns the settings to send. An update leaves out the settings that didn't
 * change. AWS's reference describes them as optional, but doesn't say that AWS
 * keeps the members of a setting that a request leaves out.
 */
function updateRequest(
  live: LiveDomain,
  current: OptionalSettings,
  patch: object,
  params: Params,
): Omit<UpdateDomainConfigInput, "DomainName"> {
  const changed = Object.fromEntries(
    SETTINGS.flatMap((name) => {
      const wanted = params[name];
      if (!(name in patch) || wanted === undefined) return [];
      return [
        [
          name,
          name === "AccessPolicies" ? wanted : withLive(current[name], wanted),
        ],
      ];
    }),
  ) as OptionalSettings;
  const request: Omit<UpdateDomainConfigInput, "DomainName"> =
    requestOf(changed);

  const newMaster = MASTER_USER.some(
    (name) => name in patch && params[name] !== undefined,
  );
  const security = params.AdvancedSecurityOptions ?? { Enabled: undefined };
  if (!newMaster && !changed.AdvancedSecurityOptions) return request;
  const turnsOn = security.Enabled && !current.AdvancedSecurityOptions?.Enabled;
  request.AdvancedSecurityOptions = {
    ...withLive(
      current.AdvancedSecurityOptions,
      params.AdvancedSecurityOptions ?? {},
    ),
    // The migration period that someone started in AWS goes on.
    ...(live.AdvancedSecurityOptions?.AnonymousAuthEnabled && {
      AnonymousAuthEnabled: true,
    }),
    ...((newMaster || (turnsOn && params.MasterUserARN)) && masterUser(params)),
  };
  return request;
}

/** AWS needs both, and deploy has the password only when it is a new one. */
const missingPassword = (patch: object, params: Params) =>
  "MasterUserName" in patch &&
  params.MasterUserName !== undefined &&
  params.MasterUserPassword === undefined
    ? "A new MasterUserName needs a new MasterUserPassword too, because deploy doesn't keep the old one."
    : undefined;

const member = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (at, name) =>
      isPlainObject(at) ? (at as Record<string, unknown>)[name] : undefined,
    value,
  );

/** Why AWS can't change `before` to `after` without a new domain. */
function irreversibleChange(
  before: object,
  after: object,
  { isLive = false } = {},
): string | undefined {
  const turnedOff = [
    "EncryptionAtRestOptions",
    "NodeToNodeEncryptionOptions",
    "AdvancedSecurityOptions",
  ].find(
    (name) =>
      member(before, name, "Enabled") === true &&
      member(after, name, "Enabled") === false,
  );
  const needsNew = (change: string) =>
    `AWS can't ${change}, and a new domain would lose the indexes and documents of this one. Set the earlier value, or declare another domain with its own ID and name.`;
  if (turnedOff) return needsNew(`turn off ${turnedOff} of a domain`);
  const key = member(after, "EncryptionAtRestOptions", "KmsKeyId");
  const oldKey = member(before, "EncryptionAtRestOptions", "KmsKeyId");
  if (
    member(before, "EncryptionAtRestOptions", "Enabled") === true &&
    typeof key === "string" &&
    // A config without a key can get the one that AWS chose for the domain.
    (typeof oldKey === "string" ? !sameKey(oldKey, key) : isLive)
  ) {
    return needsNew("change the KMS key of an encrypted domain");
  }
  if (
    member(before, "IPAddressType") === "dualstack" &&
    member(after, "IPAddressType") === "ipv4"
  ) {
    return needsNew("change IPAddressType from dualstack back to ipv4");
  }
  const vpc = (params: object) => member(params, "VPCOptions");
  const wanted = vpc(after);
  if (isUnknownAfterApply(wanted) || isUnknownAfterApply(vpc(before))) {
    return undefined;
  }
  const inVpc = (params: object) => {
    const subnets = member(params, "VPCOptions", "SubnetIds");
    return isUnknownAfterApply(subnets) || Boolean((subnets as [])?.length);
  };
  return wanted !== undefined && !inVpc(before)
    ? needsNew("move a public domain into a VPC")
    : undefined;
}

/**
 * Why deploy doesn't make a change that could lose data. This compares with the
 * live domain, so that deploy accepts what someone has turned off in AWS.
 */
function lossyChange(
  live: object,
  params: object,
  patch: object,
): string | undefined {
  const turnedOff = [
    ["ClusterConfig", "WarmEnabled"],
    ["ClusterConfig", "ColdStorageOptions", "Enabled"],
    ["AIMLOptions", "S3VectorsEngine", "Enabled"],
    ["CatalogOptions", "Enabled"],
  ].find(
    (path) =>
      path[0]! in patch &&
      member(live, ...path) === true &&
      member(params, ...path) === false,
  );
  return (
    turnedOff &&
    `Deploy doesn't turn off ${turnedOff.join(".")}, because that can lose the data that it holds. Move the data first and turn it off in OpenSearch Service, then deploy again.`
  );
}

/** Why deploy doesn't change the version, if the new one is older. */
function downgrade(
  live: string | undefined,
  wanted: string | undefined,
): string | undefined {
  if (!live || !wanted) return undefined;
  const parts = (version: string) => {
    const [engine, number = ""] = version.split("_");
    const [major, minor] = number.split(".").map(Number);
    return [engine === "OpenSearch" ? 1 : 0, major!, minor!];
  };
  const [before, after] = [parts(live), parts(wanted)];
  const at = before.findIndex((part, i) => part !== after[i]);
  return at !== -1 && after[at]! < before[at]!
    ? `AWS can't change the version ${live} back to ${wanted}. Set EngineVersion to ${live}.`
    : undefined;
}
