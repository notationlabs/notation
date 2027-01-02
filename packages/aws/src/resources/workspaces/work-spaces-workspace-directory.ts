// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeWorkspaceDirectoriesOutput } from "@notation/blueprints-aws-workspaces";
import { workSpacesClient } from "src/resources/workspaces/client";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import {
  allEntries,
  messageOf,
  readTags,
  setIamRole,
  setTags,
  STALE_READS,
} from "./shared";

const values = (
  await optionalPackage(
    "workspaces",
    () => import("@notation/blueprints-aws-workspaces/workspace-directory"),
  )
).values;

const NAME = "WorkSpacesWorkspaceDirectory";

const access = v.optional(
  v.picklist(values["WorkspaceAccessProperties.DeviceTypeWindows"]),
);
const permission = v.optional(
  v.picklist(values["SelfservicePermissions.RestartWorkspace"]),
);
const clientSetting = v.optional(
  v.picklist(values["ClientProperties.ReconnectEnabled"]),
);

const arn = v.pipe(
  v.string(),
  v.regex(/^arn:aws[a-z-]*:\S+$/, "Expected an ARN"),
);
const secretArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:aws[a-z-]{0,7}:secretsmanager:[A-Za-z0-9_/.-]{0,63}:[A-Za-z0-9_/.-]{0,63}:secret:[A-Za-z0-9_/+=.@-]{8,519}$/,
    "Expected the ARN of a secret in Secrets Manager",
  ),
);

const creationValue = v.strictObject({
  /** Whether new desktops get a public IP address. */
  EnableInternetAccess: v.optional(v.boolean()),
  /** The organizational unit of the computers, such as `OU=Desktops,DC=example,DC=com`. */
  DefaultOu: v.optional(v.string()),
  /** The security group of new desktops. */
  CustomSecurityGroupId: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^sg-([0-9a-f]{8}|[0-9a-f]{17})$/,
        "Expected the ID of a security group",
      ),
    ),
  ),
  /** Whether users are administrators of their desktop. */
  UserEnabledAsLocalAdministrator: v.optional(v.boolean()),
  EnableMaintenanceMode: v.optional(v.boolean()),
  InstanceIamRoleArn: v.optional(arn),
});

const accessValue = v.strictObject({
  DeviceTypeWindows: access,
  DeviceTypeOsx: access,
  DeviceTypeWeb: access,
  DeviceTypeIos: access,
  DeviceTypeAndroid: access,
  DeviceTypeChromeOs: access,
  DeviceTypeZeroClient: access,
  DeviceTypeLinux: access,
  DeviceTypeWorkSpacesThinClient: access,
  /** The VPC endpoints through which users reach their desktops. */
  AccessEndpointConfig: v.optional(
    v.strictObject({
      AccessEndpoints: v.array(
        v.strictObject({
          AccessEndpointType: v.picklist(
            values[
              "WorkspaceAccessProperties.AccessEndpointConfig.AccessEndpoints[].AccessEndpointType"
            ],
          ),
          VpcEndpointId: v.pipe(v.string(), v.regex(/^[\w-]{1,1000}$/)),
        }),
      ),
      InternetFallbackProtocols: v.optional(
        v.array(
          v.picklist(
            values[
              "WorkspaceAccessProperties.AccessEndpointConfig.InternetFallbackProtocols"
            ],
          ),
        ),
      ),
    }),
  ),
});

const selfServiceValue = v.strictObject({
  RestartWorkspace: permission,
  IncreaseVolumeSize: permission,
  ChangeComputeType: permission,
  SwitchRunningMode: permission,
  /** A rebuild can lose the newest files of the user. */
  RebuildWorkspace: permission,
  NestedVirtualization: permission,
  EnableEndUserAdvisor: permission,
});

const samlValue = v.strictObject({
  Status: v.picklist(values["SamlProperties.Status"]),
  /**
   * The page of the identity provider on which users sign in.
   *
   * Constraint: 8 to 200 characters
   */
  UserAccessUrl: v.optional(
    v.pipe(
      v.string(),
      v.minLength(8),
      v.maxLength(200),
      v.regex(/^https?:\/\/\S+$/, "Expected a URL"),
    ),
  ),
  RelayStateParameterName: v.optional(v.pipe(v.string(), v.minLength(1))),
});

const certificateValue = v.strictObject({
  Status: v.picklist(values["CertificateBasedAuthProperties.Status"]),
  /** The private certificate authority that signs the certificates. */
  CertificateAuthorityArn: v.optional(
    v.pipe(arn, v.minLength(5), v.maxLength(200)),
  ),
});

const streamingValue = v.strictObject({
  StreamingExperiencePreferredProtocol: v.optional(
    v.picklist(
      values["StreamingProperties.StreamingExperiencePreferredProtocol"],
    ),
  ),
  /** What users may copy and print between their device and the desktop. */
  UserSettings: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          Action: v.picklist(
            values["StreamingProperties.UserSettings[].Action"],
          ),
          Permission: v.picklist(
            values["StreamingProperties.UserSettings[].Permission"],
          ),
          MaximumLength: v.optional(
            v.pipe(v.number(), v.integer(), v.minValue(0)),
          ),
        }),
      ),
      v.minLength(1),
    ),
  ),
  StorageConnectors: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          ConnectorType: v.picklist(
            values["StreamingProperties.StorageConnectors[].ConnectorType"],
          ),
          Status: v.picklist(
            values["StreamingProperties.StorageConnectors[].Status"],
          ),
        }),
      ),
      v.minLength(1),
    ),
  ),
  GlobalAccelerator: v.optional(
    v.strictObject({
      Mode: v.picklist(values["StreamingProperties.GlobalAccelerator.Mode"]),
      PreferredProtocol: v.optional(
        v.picklist(
          values["StreamingProperties.GlobalAccelerator.PreferredProtocol"],
        ),
      ),
    }),
  ),
});

const clientValue = v.strictObject({
  /** Whether users can reconnect without signing in again. */
  ReconnectEnabled: clientSetting,
  LogUploadEnabled: clientSetting,
  ClientExperiencePolicy: v.optional(
    v.pipe(v.string(), v.regex(/^[A-Z_0-9]{1,64}$/)),
  ),
});

const entraValue = v.strictObject({
  TenantId: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9-]{1,100}$/)),
  /** The secret with the credentials of the Entra application. Only its ARN gets into the state. */
  ApplicationConfigSecretArn: secretArn,
});

const activeDirectoryValue = v.strictObject({
  DomainName: v.pipe(
    v.string(),
    v.regex(/^([a-zA-Z0-9]+[.-])+([a-zA-Z0-9])+$/, "Expected a domain"),
  ),
  /** The secret with the credentials of the service account. Only its ARN gets into the state. */
  ServiceAccountSecretArn: secretArn,
});

export type WorkSpacesWorkspaceDirectoryKey = {
  DirectoryId: string;
};

export type WorkSpacesWorkspaceDirectoryUpdateParams = {
  WorkspaceCreationProperties?: v.InferOutput<typeof creationValue>;
  WorkspaceAccessProperties?: v.InferOutput<typeof accessValue>;
  SelfservicePermissions?: v.InferOutput<typeof selfServiceValue>;
  SamlProperties?: v.InferOutput<typeof samlValue>;
  CertificateBasedAuthProperties?: v.InferOutput<typeof certificateValue>;
  EndpointEncryptionMode?: (typeof values)["EndpointEncryptionMode"][number];
  StreamingProperties?: v.InferOutput<typeof streamingValue>;
  ClientProperties?: v.InferOutput<typeof clientValue>;
  IamProperties?: { WorkspaceIamRoleArn: string };
  GroupIds?: string[];
  Tags?: Tags;
};

export type WorkSpacesWorkspaceDirectoryCreateParams =
  WorkSpacesWorkspaceDirectoryUpdateParams & {
    DirectoryServiceId?: string;
    WorkspaceDirectoryName?: string;
    WorkspaceDirectoryDescription?: string;
    WorkspaceType?: (typeof values)["WorkspaceType"][number];
    SubnetIds?: string[];
    Tenancy?: (typeof values)["Tenancy"][number];
    EnableSelfService?: boolean;
    UserIdentityType?: (typeof values)["UserIdentityType"][number];
    WorkspaceOsUserMode?: (typeof values)["WorkspaceOsUserMode"][number];
    IdcInstanceArn?: string;
    MicrosoftEntraConfig?: v.InferOutput<typeof entraValue>;
    ActiveDirectoryConfig?: v.InferOutput<typeof activeDirectoryValue>;
  };

export type WorkSpacesWorkspaceDirectoryReadResult = {
  WorkspaceSecurityGroupId?: string;
  IamRoleId?: string;
};

export type WorkSpacesWorkspaceDirectorySchema = {
  Key: WorkSpacesWorkspaceDirectoryKey;
  CreateParams: WorkSpacesWorkspaceDirectoryCreateParams;
  UpdateParams: WorkSpacesWorkspaceDirectoryUpdateParams;
  ReadResult: WorkSpacesWorkspaceDirectoryReadResult;
};

const workSpacesWorkspaceDirectory =
  resource<WorkSpacesWorkspaceDirectorySchema>({
    type: "aws/workspaces/WorkSpacesWorkspaceDirectory",
    provider: "@notation/aws/resources/workspaces",
    deletes: "the registration and the settings of the directory",
    untested: true,
    readLagsCreate: true,
  });

const fixed = <const Name extends string, Value>(
  name: Name,
  value: v.GenericSchema<Value>,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: () =>
      `WorkSpaces uses ${name} only when it registers the directory. Set it back, or declare another directory with its own ID.`,
  }) as const;

const setting = <Value>(value: v.GenericSchema<Value>) =>
  ({ propertyType: "param", presence: "optional", value }) as const;

const workSpacesWorkspaceDirectoryItems = {
  /** The ID of the directory: `DirectoryServiceId`, or the one that WorkSpaces assigns. */
  DirectoryId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The ID of an existing directory of AWS Directory Service, such as
   * `d-0123456789`. Without it, WorkSpaces makes a directory of its own, which
   * needs a `WorkspaceDirectoryName`.
   */
  DirectoryServiceId: fixed(
    "DirectoryServiceId",
    v.pipe(
      v.string(),
      v.regex(
        /^(d-[0-9a-f]{8,63}|wsd-[0-9a-z]{8,63})$/,
        "Expected an ID such as d-0123456789",
      ),
    ),
  ),
  /**
   * The name of the directory.
   *
   * Constraint: 2 to 65 letters, digits, spaces and `_ . -`
   */
  WorkspaceDirectoryName: fixed(
    "WorkspaceDirectoryName",
    v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9][a-zA-Z0-9_.\s-]{1,64}$/,
        "Expected 2 to 65 letters, digits, spaces and _ . -",
      ),
    ),
  ),
  /**
   * What the directory is for.
   *
   * Constraint: 2 to 256 characters
   */
  WorkspaceDirectoryDescription: fixed(
    "WorkspaceDirectoryDescription",
    v.pipe(
      v.string(),
      v.regex(/^[a-zA-Z0-9_][\\a-zA-Z0-9_@#%*+=:?./!\s-]{1,255}$/),
    ),
  ),
  /** Whether the directory is for desktops of one user each, or for pools. */
  WorkspaceType: fixed("WorkspaceType", v.picklist(values.WorkspaceType)),
  /**
   * The subnets of the desktops, in two Availability Zones.
   *
   * Constraint: 0 to 2 entries
   */
  SubnetIds: fixed(
    "SubnetIds",
    v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^subnet-([0-9a-f]{8}|[0-9a-f]{17})$/,
            "Expected the ID of a subnet",
          ),
        ),
      ),
      v.maxLength(2),
    ),
  ),
  /** `DEDICATED` runs the desktops on hardware of your own, for your own licenses. */
  Tenancy: fixed("Tenancy", v.picklist(values.Tenancy)),
  /** Whether users can change their desktop. `SelfservicePermissions` says what they can change. */
  EnableSelfService: fixed("EnableSelfService", v.boolean()),
  /** Where the users come from. */
  UserIdentityType: fixed(
    "UserIdentityType",
    v.picklist(values.UserIdentityType),
  ),
  /** How the operating system knows the users. */
  WorkspaceOsUserMode: fixed(
    "WorkspaceOsUserMode",
    v.picklist(values.WorkspaceOsUserMode),
  ),
  /** The ARN of the instance of IAM Identity Center. */
  IdcInstanceArn: fixed("IdcInstanceArn", arn),
  /** The tenant of Microsoft Entra that the desktops join. */
  MicrosoftEntraConfig: fixed("MicrosoftEntraConfig", entraValue),
  /** The Active Directory that the desktops of a pool join. */
  ActiveDirectoryConfig: fixed("ActiveDirectoryConfig", activeDirectoryValue),
  /** The defaults of new desktops. */
  WorkspaceCreationProperties: setting(creationValue),
  /** From which devices users can reach their desktops. */
  WorkspaceAccessProperties: setting(accessValue),
  /** What users can change in their desktop. */
  SelfservicePermissions: setting(selfServiceValue),
  /** The sign-in with SAML 2.0. */
  SamlProperties: setting(samlValue),
  /** The sign-in to Windows with a certificate. */
  CertificateBasedAuthProperties: setting(certificateValue),
  /** How the connections to the desktops are encrypted. */
  EndpointEncryptionMode: setting(v.picklist(values.EndpointEncryptionMode)),
  /** How desktops are streamed, and what users can copy. */
  StreamingProperties: setting(streamingValue),
  /** The settings of the WorkSpaces client. */
  ClientProperties: setting(clientValue),
  /** The IAM role of the desktops that have none of their own. */
  IamProperties: setting(v.strictObject({ WorkspaceIamRoleArn: arn })),
  /**
   * The IP access control groups, which say from which addresses users can
   * connect. Without a group, they can connect from everywhere.
   *
   * Constraint: 0 to 35 entries
   */
  GroupIds: setting(
    v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^wsipg-[0-9a-z]{8,63}$/,
            "Expected an ID such as wsipg-0123456789",
          ),
        ),
      ),
      v.maxLength(35),
    ),
  ),
  /**
   * The tags of the directory.
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The security group that WorkSpaces gives new desktops. */
  WorkspaceSecurityGroupId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The role that WorkSpaces uses. */
  IamRoleId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

type Params = WorkSpacesWorkspaceDirectoryUpdateParams;
type Settings = Omit<Params, "Tags">;
type Directory = NonNullable<
  DescribeWorkspaceDirectoriesOutput["Directories"]
>[number];
type Key = WorkSpacesWorkspaceDirectoryKey;
type Context = ResourceOperationContext | undefined;

/** The settings that other calls than the registration make. */
const SETTINGS = [
  "WorkspaceCreationProperties",
  "WorkspaceAccessProperties",
  "SelfservicePermissions",
  "SamlProperties",
  "CertificateBasedAuthProperties",
  "EndpointEncryptionMode",
  "StreamingProperties",
  "ClientProperties",
  "IamProperties",
  "GroupIds",
] as const satisfies (keyof Settings)[];

/** The members that an update can remove. */
const REMOVABLE = {
  "SamlProperties.UserAccessUrl": "SAML_PROPERTIES_USER_ACCESS_URL",
  "SamlProperties.RelayStateParameterName":
    "SAML_PROPERTIES_RELAY_STATE_PARAMETER_NAME",
  "CertificateBasedAuthProperties.CertificateAuthorityArn":
    "CERTIFICATE_BASED_AUTH_PROPERTIES_CERTIFICATE_AUTHORITY_ARN",
} as const;

/**
 * Untested. Replacement is disabled. Registers a directory with WorkSpaces, and
 * sets what its users can do. Deploy refuses a directory that is registered
 * already.
 *
 * Follows the blueprint `aws/workspaces/workspace-directory` at version 1.0.1.
 */
export const WorkSpacesWorkspaceDirectory = workSpacesWorkspaceDirectory
  .defineSchema(workSpacesWorkspaceDirectoryItems)
  .defineOperations({
    create: async (params, context) => {
      const DirectoryId = createdKey(context) ?? (await register(params));
      const key = { DirectoryId };
      await finishLongCreate(NAME, DirectoryId, context, async (current) => {
        const live = await readDirectory(key);
        checkRegistered(key, live, current);
        for (const name of SETTINGS) {
          if (params[name] === undefined) continue;
          await applySetting(key, name, params, undefined, live);
        }
      });
      return key;
    },

    // The params that can't change are left out.
    read: async (key, context, params) => {
      checkCreated(NAME, key.DirectoryId);
      const live = await readDirectory(key);
      checkRegistered(key, live, context);
      return {
        ...key,
        ...observedSettings<Settings>(
          SETTINGS,
          await liveSettings(key, live, params?.ClientProperties !== undefined),
          params,
        ),
        Tags: await readTags(NAME, key.DirectoryId),
        WorkspaceSecurityGroupId: live.WorkspaceSecurityGroupId || undefined,
        IamRoleId: live.IamRoleId || undefined,
      };
    },

    update: async (key, patch, params, state, context) => {
      const live = await readDirectory(key);
      checkRegistered(key, live, context);
      const removed = removedSetting(onlyIn(patch, state ?? {}), params);
      if (removed) throw new Error(removed);
      for (const name of SETTINGS) {
        if (name in patch) await applySetting(key, name, params, state, live);
      }
      if ("Tags" in patch) await setTags(NAME, key.DirectoryId, params.Tags);
    },

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(readDirectory(key));
        if (!live) return;
        const reads = Number(context?.reads ?? 0);
        if (live.State !== "DEREGISTERING") {
          if (!context?.deleting) await deregister(key);
          else if (reads >= STALE_READS) {
            throw new Error(
              `WorkSpaces accepted the request to deregister ${nameOf(key)}, but it has the state ${live.State}. ${live.ErrorMessage ?? ""} Check it in the WorkSpaces console before you try again.`,
            );
          }
        }
        throw waiting(`WorkSpaces to deregister ${nameOf(key)}`, context, {
          deleting: true,
          reads: reads + 1,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its registration and settings. Its users would need a new registration code.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return removedSetting(previous, desired);
    },
  });

export type WorkSpacesWorkspaceDirectoryInstance = InstanceType<
  typeof WorkSpacesWorkspaceDirectory
>;

const nameOf = ({ DirectoryId }: Key) => `the directory ${DirectoryId}`;

const onlyIn = (patch: object, state: Partial<Params>): Partial<Params> =>
  Object.fromEntries(
    Object.entries(state).filter(([name]) => name in patch),
  ) as Partial<Params>;

/** Why deploy can't make a change that removes a setting from the config. */
function removedSetting(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const settings = Object.fromEntries(
    SETTINGS.map((name) => [name, previous[name]]),
  );
  const removed = removedMember(settings, desired, {
    resets: ["IamProperties", ...Object.keys(REMOVABLE)],
  });
  if (!removed) return undefined;
  if (removed === "GroupIds") {
    return "Without an IP access control group, users can connect from every address. If you want that, set GroupIds to [] instead of removing it.";
  }
  if (/^(Saml|CertificateBasedAuth)Properties$/.test(removed)) {
    return `Set Status of ${removed} to "DISABLED" instead of removing it.`;
  }
  return `AWS doesn't document how an update removes ${removed} from a directory. Set the value that you want instead.`;
}

async function listDirectories(
  request: { DirectoryIds: string[] } | object,
): Promise<Directory[]> {
  const entries = await allEntries(NAME, async (NextToken) => {
    const page = await workSpacesClient().describeWorkspaceDirectories({
      ...request,
      NextToken,
    });
    return { entries: page.Directories, next: page.NextToken };
  });
  return entries.filter(({ State }) => State !== "DEREGISTERED");
}

async function readDirectory({ DirectoryId }: Key): Promise<Directory> {
  const live = (await listDirectories({ DirectoryIds: [DirectoryId] })).find(
    (entry) => entry.DirectoryId === DirectoryId,
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

function checkRegistered(key: Key, live: Directory, context: Context): void {
  if (live.State === "REGISTERING" || live.State === "DEREGISTERING") {
    throw waiting(`${nameOf(key)}, which is ${live.State}`, context);
  }
  if (live.State === "ERROR") {
    throw new Error(
      `WorkSpaces couldn't register ${nameOf(key)}: ${live.ErrorMessage ?? "It gave no reason."}`,
    );
  }
}

/** Registers the directory, and returns its ID. */
async function register(
  params: WorkSpacesWorkspaceDirectoryCreateParams,
): Promise<string> {
  const { DirectoryServiceId, WorkspaceDirectoryName } = params;
  if (!DirectoryServiceId && !WorkspaceDirectoryName) {
    throw new Error(
      "A directory needs a DirectoryServiceId, or a WorkspaceDirectoryName if WorkSpaces makes a new one. Without the name, deploy couldn't find the directory after an interrupted create.",
    );
  }
  const directories =
    (await orMissing(
      listDirectories(
        DirectoryServiceId ? { DirectoryIds: [DirectoryServiceId] } : {},
      ),
    )) ?? [];
  const existing = directories.find((entry) =>
    DirectoryServiceId
      ? entry.DirectoryId === DirectoryServiceId
      : entry.WorkspaceDirectoryName === WorkspaceDirectoryName,
  );
  if (existing) {
    throw new Error(
      existing.State === "DEREGISTERING"
        ? `WorkSpaces is still deregistering ${nameOf(existing as Key)}. Deploy again when it is gone.`
        : `Refusing to take over ${nameOf(existing as Key)}, which is registered already. An interrupted deploy can have registered it. If nobody uses it, deregister it and deploy again.`,
    );
  }
  let output;
  try {
    output = await workSpacesClient().registerWorkspaceDirectory({
      DirectoryId: DirectoryServiceId,
      WorkspaceDirectoryName,
      WorkspaceDirectoryDescription: params.WorkspaceDirectoryDescription,
      WorkspaceType: params.WorkspaceType,
      SubnetIds: params.SubnetIds,
      Tenancy: params.Tenancy,
      EnableSelfService: params.EnableSelfService,
      UserIdentityType: params.UserIdentityType,
      WorkspaceOsUserMode: params.WorkspaceOsUserMode,
      IdcInstanceArn: params.IdcInstanceArn,
      MicrosoftEntraConfig: params.MicrosoftEntraConfig,
      ActiveDirectoryConfig: params.ActiveDirectoryConfig,
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    const known = matchError(error);
    // Deploy would take over the directory of someone else.
    if (known?.kind === "already exists") throw error;
    throw mapToStandardCreateError(error, { known });
  }
  const DirectoryId = output.DirectoryId ?? DirectoryServiceId;
  if (DirectoryId) return DirectoryId;
  throw new Error(
    "RegisterWorkspaceDirectory returned no DirectoryId. Check your directories before you deploy again.",
  );
}

async function deregister({ DirectoryId }: Key): Promise<void> {
  try {
    await workSpacesClient().deregisterWorkspaceDirectory({ DirectoryId });
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    if (known?.kind !== "refused") throw mapToStandardError(error, { known });
    throw new ResourceDeletionRefusedError(
      `WorkSpaces refused to deregister the directory ${DirectoryId}: ${messageOf(error)} Delete its WorkSpaces first, then try again.`,
      { cause: error },
    );
  }
}

/** Returns the settings in the form of config. Only another call returns those of the client. */
async function liveSettings(
  { DirectoryId }: Key,
  live: Directory,
  withClient: boolean,
): Promise<Settings> {
  const { ipGroupIds, ...settings } = live;
  let ClientProperties;
  if (withClient) {
    const output = await readOrMissing(NAME, () =>
      workSpacesClient().describeClientProperties({
        ResourceIds: [DirectoryId],
      }),
    );
    ClientProperties = output.ClientPropertiesList?.find(
      (entry) => entry.ResourceId === DirectoryId,
    )?.ClientProperties;
  }
  return { ...settings, ClientProperties, GroupIds: ipGroupIds } as Settings;
}

/** Makes one setting equal to config. `state` has what deploy set before. */
async function applySetting(
  key: Key,
  name: keyof Settings,
  params: Params,
  state: Partial<Params> | undefined,
  directory: Directory,
): Promise<void> {
  const client = workSpacesClient();
  const ResourceId = key.DirectoryId;
  if (name === "IamProperties") {
    await setIamRole(ResourceId, params.IamProperties?.WorkspaceIamRoleArn);
    return;
  }
  if (name === "GroupIds") {
    await setGroups(key, directory.ipGroupIds ?? [], params.GroupIds ?? []);
    return;
  }
  const live = await liveSettings(key, directory, name === "ClientProperties");
  const PropertiesToDelete = removedProperties(name, params, state);
  // AWS doesn't say what an update does to a member that it leaves out, so this
  // also has the live members that config doesn't set.
  const sent = settingsToSend<Settings>([name], live, {}, params);
  for (const member of PropertiesToDelete.members) {
    delete (sent[name] as Record<string, unknown>)[member];
  }
  const deleted =
    PropertiesToDelete.names.length > 0 ? PropertiesToDelete.names : undefined;
  await change(async () => {
    switch (name) {
      case "WorkspaceCreationProperties":
        return client.modifyWorkspaceCreationProperties({
          ResourceId,
          WorkspaceCreationProperties: sent.WorkspaceCreationProperties!,
        });
      case "WorkspaceAccessProperties":
        return client.modifyWorkspaceAccessProperties({
          ResourceId,
          WorkspaceAccessProperties: sent.WorkspaceAccessProperties!,
        });
      case "SelfservicePermissions":
        return client.modifySelfservicePermissions({
          ResourceId,
          SelfservicePermissions: sent.SelfservicePermissions!,
        });
      case "SamlProperties":
        return client.modifySamlProperties({
          ResourceId,
          SamlProperties: sent.SamlProperties,
          PropertiesToDelete: deleted as never,
        });
      case "CertificateBasedAuthProperties":
        return client.modifyCertificateBasedAuthProperties({
          ResourceId,
          CertificateBasedAuthProperties: sent.CertificateBasedAuthProperties,
          PropertiesToDelete: deleted as never,
        });
      case "EndpointEncryptionMode":
        return client.modifyEndpointEncryptionMode({
          DirectoryId: ResourceId,
          EndpointEncryptionMode: sent.EndpointEncryptionMode!,
        });
      case "StreamingProperties":
        return client.modifyStreamingProperties({
          ResourceId,
          StreamingProperties: sent.StreamingProperties,
        });
      case "ClientProperties":
        return client.modifyClientProperties({
          ResourceId,
          ClientProperties: sent.ClientProperties!,
        });
    }
  });
}

/** The members that config had and has no longer, and the names that AWS gives them. */
function removedProperties(
  name: keyof Settings,
  params: Params,
  state: Partial<Params> | undefined,
): { members: string[]; names: string[] } {
  const before = (state?.[name] ?? {}) as Record<string, unknown>;
  const after = (params[name] ?? {}) as Record<string, unknown>;
  const removed = Object.entries(REMOVABLE).flatMap(([path, deletable]) => {
    const [setting, member] = path.split(".") as [string, string];
    return setting === name &&
      before[member] !== undefined &&
      after[member] === undefined
      ? [[member, deletable] as const]
      : [];
  });
  return {
    members: removed.map(([member]) => member),
    names: removed.map(([, deletable]) => deletable),
  };
}

/**
 * Adds the missing groups before it removes others. Without any group, users
 * could connect from every address for a moment.
 */
async function setGroups(
  { DirectoryId }: Key,
  live: string[],
  wanted: string[],
): Promise<void> {
  const client = workSpacesClient();
  const added = wanted.filter((id) => !live.includes(id));
  const removed = live.filter((id) => !wanted.includes(id));
  if (added.length > 0) {
    await change(() =>
      client.associateIpGroups({ DirectoryId, GroupIds: added }),
    );
  }
  if (removed.length > 0) {
    await change(() =>
      client.disassociateIpGroups({ DirectoryId, GroupIds: removed }),
    );
  }
}
