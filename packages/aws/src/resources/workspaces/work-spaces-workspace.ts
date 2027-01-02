// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeWorkspacesOutput } from "@notation/blueprints-aws-workspaces";
import { workSpacesClient } from "src/resources/workspaces/client";
import { change, orMissing } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import {
  allEntries,
  readTags,
  setIamRole,
  setTags,
  STALE_READS,
} from "./shared";

const values = (
  await optionalPackage(
    "workspaces",
    () => import("@notation/blueprints-aws-workspaces/workspace"),
  )
).values;

const NAME = "WorkSpacesWorkspace";

/** The user name of a WorkSpace that belongs to nobody, and has a name instead. */
const NO_USER = "[UNDEFINED]";

const whole = v.pipe(v.number(), v.integer(), v.minValue(1));

const propertiesValue = v.strictObject({
  /** `AUTO_STOP` stops the desktop some time after the user logs off, and bills by the hour. */
  RunningMode: v.optional(
    v.picklist(values["WorkspaceProperties.RunningMode"]),
  ),
  /** How many minutes after the user logs off the desktop stops, in steps of 60. */
  RunningModeAutoStopTimeoutInMinutes: v.optional(whole),
  /** The size of the root volume. It can only grow. */
  RootVolumeSizeGib: v.optional(whole),
  /** The size of the volume with the files of the user. It can only grow. */
  UserVolumeSizeGib: v.optional(whole),
  /** The hardware of the desktop. */
  ComputeTypeName: v.optional(
    v.picklist(values["WorkspaceProperties.ComputeTypeName"]),
  ),
  /** `WSP` stands for DCV. */
  Protocols: v.optional(
    v.array(v.picklist(values["WorkspaceProperties.Protocols"])),
  ),
  /** The operating system. It can't change. */
  OperatingSystemName: v.optional(
    v.picklist(values["WorkspaceProperties.OperatingSystemName"]),
  ),
  GlobalAccelerator: v.optional(
    v.strictObject({
      Mode: v.picklist(values["WorkspaceProperties.GlobalAccelerator.Mode"]),
      PreferredProtocol: v.optional(
        v.picklist(
          values["WorkspaceProperties.GlobalAccelerator.PreferredProtocol"],
        ),
      ),
    }),
  ),
  NestedVirtualizationEnabled: v.optional(v.boolean()),
});

const roleArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:aws[a-z-]{0,7}:[A-Za-z0-9][A-Za-z0-9_/.-]{0,62}:[A-Za-z0-9_/.-]{0,63}:[A-Za-z0-9_/.-]{0,63}:[A-Za-z0-9][A-Za-z0-9:_/+=,@.\\-]{0,1023}$/,
    "Expected the ARN of a role",
  ),
);

type Properties = v.InferOutput<typeof propertiesValue>;
type Context = ResourceOperationContext | undefined;

export type WorkSpacesWorkspaceKey = {
  WorkspaceId: string;
};

export type WorkSpacesWorkspaceUpdateParams = {
  WorkspaceProperties?: Properties;
  IamProperties?: { WorkspaceIamRoleArn: string };
  Tags?: Tags;
};

export type WorkSpacesWorkspaceCreateParams =
  WorkSpacesWorkspaceUpdateParams & {
    DirectoryId: string;
    UserName: string;
    BundleId: string;
    WorkspaceName?: string;
    VolumeEncryptionKey?: string;
    UserVolumeEncryptionEnabled?: boolean;
    RootVolumeEncryptionEnabled?: boolean;
    Ipv6Address?: string;
    AgenticPersonaConfigurationId?: string;
  };

export type WorkSpacesWorkspaceReadResult = {
  ComputerName?: string;
  IpAddress?: string;
};

export type WorkSpacesWorkspaceSchema = {
  Key: WorkSpacesWorkspaceKey;
  CreateParams: WorkSpacesWorkspaceCreateParams;
  UpdateParams: WorkSpacesWorkspaceUpdateParams;
  ReadResult: WorkSpacesWorkspaceReadResult;
};

const workSpacesWorkspace = resource<WorkSpacesWorkspaceSchema>({
  type: "aws/workspaces/WorkSpacesWorkspace",
  provider: "@notation/aws/resources/workspaces",
  deletes: "the files of the user",
  untested: true,
  readLagsCreate: true,
  // AWS says to remove the WorkSpaces before deregistering a directory, and to
  // delete those of a bundle before deleting the bundle.
  blocksDeleteOf: [
    "aws/workspaces/WorkSpacesWorkspaceDirectory",
    "aws/workspaces/WorkSpacesWorkspaceBundle",
  ],
});

const fixedParam = (name: string) => () =>
  `WorkSpaces uses ${name} only when it creates the desktop, and a new desktop would delete the files of the user. Set ${name} back. If you need the change, back up the files, and then declare another WorkSpace with its own ID.`;

const fixed = <const Name extends string, Value>(
  name: Name,
  value: v.GenericSchema<Value>,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: fixedParam(name),
  }) as const;

const workSpacesWorkspaceItems = {
  /** The ID that AWS gives the desktop. */
  WorkspaceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The ID of the directory, which must be registered with WorkSpaces. */
  DirectoryId: {
    ...fixed(
      "DirectoryId",
      v.pipe(
        v.string(),
        v.regex(
          /^(d-[0-9a-f]{8,63}|wsd-[0-9a-z]{8,63})$/,
          "Expected an ID such as d-0123456789",
        ),
      ),
    ),
    presence: "required",
  },
  /**
   * The user in the directory who gets the desktop, or `[UNDEFINED]` for one
   * that belongs to nobody. Set `WorkspaceName` then.
   *
   * Constraint: 1 to 63 characters
   */
  UserName: {
    ...fixed("UserName", v.pipe(v.string(), v.minLength(1), v.maxLength(63))),
    presence: "required",
  },
  /** The ID of the bundle, which has the image and the hardware. */
  BundleId: {
    ...fixed(
      "BundleId",
      v.pipe(
        v.string(),
        v.regex(
          /^wsb-[0-9a-z]{8,63}$/,
          "Expected an ID such as wsb-0123456789",
        ),
      ),
    ),
    presence: "required",
  },
  /**
   * The name of a desktop that belongs to nobody.
   *
   * Constraint: 2 to 64 letters, digits and `_ . ( ) -`
   */
  WorkspaceName: fixed(
    "WorkspaceName",
    v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_()][a-zA-Z0-9_.()-]{1,63}$/,
        "Expected 2 to 64 letters, digits and _ . ( ) -",
      ),
    ),
  ),
  /** The ARN of the symmetric KMS key that encrypts the volumes. */
  VolumeEncryptionKey: fixed("VolumeEncryptionKey", v.string()),
  /** Whether the volume with the files of the user is encrypted. */
  UserVolumeEncryptionEnabled: fixed(
    "UserVolumeEncryptionEnabled",
    v.boolean(),
  ),
  /** Whether the root volume is encrypted. This can add an hour to the create. */
  RootVolumeEncryptionEnabled: fixed(
    "RootVolumeEncryptionEnabled",
    v.boolean(),
  ),
  /** The IPv6 address of the desktop. */
  Ipv6Address: fixed("Ipv6Address", v.string()),
  /** The persona configuration of a desktop for AI agents. */
  AgenticPersonaConfigurationId: fixed(
    "AgenticPersonaConfigurationId",
    v.pipe(
      v.string(),
      v.regex(
        /^wsapc-[0-9a-z]{8,58}$/,
        "Expected an ID such as wsapc-0123456789",
      ),
    ),
  ),
  /** The hardware of the desktop, and how it runs. What you leave out comes from the bundle. */
  WorkspaceProperties: {
    propertyType: "param",
    presence: "optional",
    value: propertiesValue,
  },
  /** The IAM role of the desktop. Without it, the desktop has the role of its directory. */
  IamProperties: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({ WorkspaceIamRoleArn: roleArn }),
  },
  /**
   * The tags of the desktop.
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The name of the computer that the operating system shows. */
  ComputerName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The IP address of the desktop. */
  IpAddress: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

type Params = WorkSpacesWorkspaceUpdateParams;
type Workspace = NonNullable<DescribeWorkspacesOutput["Workspaces"]>[number];

/**
 * Untested. Replacement is disabled. A desktop that keeps the files of its user.
 * Deploy looks for a desktop of the user in the directory before it creates one,
 * and refuses it. Can't create a standby desktop in another region.
 *
 * Follows the blueprint `aws/workspaces/workspace` at version 1.0.1.
 */
export const WorkSpacesWorkspace = workSpacesWorkspace
  .defineSchema(workSpacesWorkspaceItems)
  .defineOperations({
    create: async (params) => {
      checkUser(params);
      await refuseExisting(params);
      let output;
      try {
        output = await workSpacesClient().createWorkspaces({
          Workspaces: [
            {
              DirectoryId: params.DirectoryId,
              UserName: params.UserName,
              BundleId: params.BundleId,
              WorkspaceName: params.WorkspaceName,
              VolumeEncryptionKey: params.VolumeEncryptionKey,
              UserVolumeEncryptionEnabled: params.UserVolumeEncryptionEnabled,
              RootVolumeEncryptionEnabled: params.RootVolumeEncryptionEnabled,
              Ipv6Address: params.Ipv6Address,
              AgenticPersonaConfigurationId:
                params.AgenticPersonaConfigurationId,
              WorkspaceProperties: params.WorkspaceProperties,
              IamProperties: params.IamProperties,
              Tags: tagList(params.Tags, "Key", "Value"),
            },
          ],
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      const WorkspaceId = output.PendingRequests?.[0]?.WorkspaceId;
      if (WorkspaceId) return { WorkspaceId };
      // WorkSpaces answers a request that it refuses without an error.
      const [failed] = output.FailedRequests ?? [];
      throw new Error(
        failed
          ? `WorkSpaces couldn't create the desktop of ${params.UserName}: ${reasonOf(failed)}`
          : "CreateWorkspaces returned no WorkspaceId. Check your WorkSpaces before you deploy again.",
      );
    },

    // Deploy records the desktop before this read, so the wait for a new one is
    // here. The params that can't change are left out.
    read: async (key, context, params) => {
      const live = await readWorkspace(key);
      if (live.State === "PENDING" || live.State === "TERMINATING") {
        throw waiting(`${nameOf(key)}, which is ${live.State}`, context);
      }
      if (live.State === "ERROR") {
        throw new Error(
          `WorkSpaces reports ERROR for ${nameOf(key)}: ${reasonOf(live)} Fix the cause in the WorkSpaces console. Destroying the desktop deletes the files of the user.`,
        );
      }
      return {
        ...key,
        ...observedSettings<Params>(
          ["WorkspaceProperties", "IamProperties"],
          live as Params,
          params,
        ),
        Tags: await readTags(NAME, key.WorkspaceId),
        ComputerName: live.ComputerName || undefined,
        IpAddress: live.IpAddress || undefined,
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        if ("WorkspaceProperties" in patch) {
          await changeProperties(key, params.WorkspaceProperties, context);
        }
        if ("IamProperties" in patch) {
          await setIamRole(
            key.WorkspaceId,
            params.IamProperties?.WorkspaceIamRoleArn,
          );
        }
        if ("Tags" in patch) await setTags(NAME, key.WorkspaceId, params.Tags);
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(readWorkspace(key));
        if (!live) return;
        const reads = Number(context?.reads ?? 0);
        if (live.State !== "TERMINATING") {
          if (!context?.deleting) await terminate(key);
          else if (reads >= STALE_READS) {
            throw new Error(
              `WorkSpaces accepted the delete of ${nameOf(key)}, but it has the state ${live.State}. Check it in the WorkSpaces console before you try again.`,
            );
          }
        }
        throw waiting(`WorkSpaces to delete ${nameOf(key)}`, context, {
          deleting: true,
          reads: reads + 1,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete the files of the user.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const before = previous.WorkspaceProperties;
      const after = desired.WorkspaceProperties;
      if (!before || isUnknownAfterApply(after)) return undefined;
      const removed = removedMember(
        { WorkspaceProperties: before },
        { WorkspaceProperties: after },
      );
      if (removed) {
        return `AWS doesn't document how an update removes ${removed} from a WorkSpace. Set the value that you want instead.`;
      }
      if (
        before.OperatingSystemName &&
        !isUnknownAfterApply(after?.OperatingSystemName) &&
        before.OperatingSystemName !== after?.OperatingSystemName
      ) {
        return fixedParam("OperatingSystemName")();
      }
      return VOLUMES.map((name) =>
        shrinks(name, before[name], after?.[name]),
      ).find(Boolean);
    },
  });

export type WorkSpacesWorkspaceInstance = InstanceType<
  typeof WorkSpacesWorkspace
>;

const nameOf = ({ WorkspaceId }: WorkSpacesWorkspaceKey) =>
  `the WorkSpace ${WorkspaceId}`;

const reasonOf = (failed: { ErrorCode?: string; ErrorMessage?: string }) =>
  [failed.ErrorCode, failed.ErrorMessage].filter(Boolean).join(": ") ||
  "It gave no reason.";

function checkUser(params: WorkSpacesWorkspaceCreateParams): void {
  const named = params.WorkspaceName !== undefined;
  if (named === (params.UserName === NO_USER)) return;
  throw new Error(
    named
      ? `WorkspaceName is only for a desktop that belongs to nobody. Remove it, or set UserName to "${NO_USER}".`
      : `A desktop with the UserName "${NO_USER}" needs a WorkspaceName.`,
  );
}

/**
 * Throws if the user has a desktop in the directory already. A create whose
 * answer got lost can have made it, and a second one would cost money too.
 */
async function refuseExisting(
  params: WorkSpacesWorkspaceCreateParams,
): Promise<void> {
  const { DirectoryId, UserName, WorkspaceName } = params;
  const found = await orMissing(
    allEntries(NAME, async (NextToken) => {
      const page = await workSpacesClient().describeWorkspaces({
        DirectoryId,
        UserName: UserName === NO_USER ? undefined : UserName,
        NextToken,
      });
      return { entries: page.Workspaces, next: page.NextToken };
    }),
  );
  const existing = found?.find(
    (entry) =>
      entry.State !== "TERMINATED" &&
      (UserName !== NO_USER || entry.WorkspaceName === WorkspaceName),
  );
  if (!existing) return;
  const owner = WorkspaceName ?? UserName;
  throw new Error(
    existing.State === "TERMINATING"
      ? `WorkSpaces is still deleting the WorkSpace ${existing.WorkspaceId} of ${owner}. Deploy again when it is gone.`
      : `Refusing to create a WorkSpace for ${owner}, because ${existing.WorkspaceId} exists in the directory ${DirectoryId}. An interrupted deploy can have made it. If nobody needs its files, delete it and deploy again.`,
  );
}

async function readWorkspace(key: WorkSpacesWorkspaceKey): Promise<Workspace> {
  const entries = await allEntries(NAME, async (NextToken) => {
    const page = await workSpacesClient().describeWorkspaces({
      WorkspaceIds: [key.WorkspaceId],
      NextToken,
    });
    return { entries: page.Workspaces, next: page.NextToken };
  });
  const live = entries.find((entry) => entry.WorkspaceId === key.WorkspaceId);
  if (!live || live.State === "TERMINATED") {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  return live;
}

async function terminate(key: WorkSpacesWorkspaceKey): Promise<void> {
  let output;
  try {
    output = await workSpacesClient().terminateWorkspaces({
      TerminateWorkspaceRequests: [{ WorkspaceId: key.WorkspaceId }],
    });
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
  // WorkSpaces answers a request that it refuses without an error.
  const [failed] = output.FailedRequests ?? [];
  if (!failed || !(await orMissing(readWorkspace(key)))) return;
  throw new ResourceDeletionRefusedError(
    `WorkSpaces refused to delete ${nameOf(key)}: ${reasonOf(failed)} It can't delete a WorkSpace in the state SUSPENDED.`,
  );
}

const VOLUMES = ["RootVolumeSizeGib", "UserVolumeSizeGib"] as const;

/** The properties whose change takes a while, with the name of the change. */
const SLOW = {
  ComputeTypeName: "COMPUTE_TYPE",
  RootVolumeSizeGib: "ROOT_VOLUME",
  UserVolumeSizeGib: "USER_VOLUME",
  Protocols: "PROTOCOL",
  NestedVirtualizationEnabled: "NESTED_VIRTUALIZATION",
} as const;
type Slow = keyof typeof SLOW;

const QUICK = [
  "RunningMode",
  "RunningModeAutoStopTimeoutInMinutes",
  "GlobalAccelerator",
] as const;

/** The states of a desktop that WorkSpaces is changing. */
const BUSY = [
  "PENDING",
  "REBOOTING",
  "STARTING",
  "REBUILDING",
  "RESTORING",
  "UPDATING",
  "STOPPING",
];

/** Why deploy can't make a volume smaller, if that is what the change does. */
function shrinks(
  name: (typeof VOLUMES)[number],
  from: unknown,
  to: unknown,
): string | undefined {
  if (typeof from !== "number" || typeof to !== "number" || to >= from) return;
  return `WorkSpaces can't make a volume smaller. Set ${name} to ${from} or more.`;
}

/**
 * Makes the properties equal to config, one change after the other, because
 * WorkSpaces refuses a change while it makes another one. Each request has only
 * what differs, because it can't have a compute type together with a volume.
 */
async function changeProperties(
  key: WorkSpacesWorkspaceKey,
  wanted: Properties = {},
  context: Context,
): Promise<void> {
  const workspace = await readWorkspace(key);
  const live = (workspace.WorkspaceProperties ?? {}) as Properties;
  for (const name of VOLUMES) {
    const problem = shrinks(name, live[name], wanted[name]);
    if (problem) throw new Error(problem);
  }
  const changes = workspace.ModificationStates ?? [];
  if (
    changes.some(({ State }) => State !== "UPDATE_FAILED") ||
    BUSY.includes(workspace.State ?? "")
  ) {
    throw waiting(`WorkSpaces to change ${nameOf(key)}`, context);
  }
  const differs = (name: Slow) =>
    wanted[name] !== undefined &&
    !sameValue(
      wanted[name],
      live[name] ??
        (name === "NestedVirtualizationEnabled" ? false : undefined),
    );
  const send = (WorkspaceProperties: Properties) =>
    change(() =>
      workSpacesClient().modifyWorkspaceProperties({
        WorkspaceId: key.WorkspaceId,
        WorkspaceProperties,
      }),
    );

  const made = (context?.made ?? []) as Slow[];
  const last = made.at(-1);
  if (last && differs(last)) {
    const reads = Number(context?.reads ?? 0);
    if (reads < STALE_READS) {
      throw waiting(`WorkSpaces to change ${last} of ${nameOf(key)}`, context, {
        reads: reads + 1,
      });
    }
    const failed = changes.some(({ Resource }) => Resource === SLOW[last]);
    throw new Error(
      failed
        ? `WorkSpaces couldn't change ${last} of ${nameOf(key)}. Check the desktop in the WorkSpaces console, then deploy again.`
        : `WorkSpaces accepted the change of ${last}, but ${nameOf(key)} still has the old value. Deploy again later.`,
    );
  }
  for (const name of Object.keys(SLOW) as Slow[]) {
    if (!differs(name)) continue;
    await send({ [name]: wanted[name] });
    throw waiting(`WorkSpaces to change ${name} of ${nameOf(key)}`, context, {
      made: [...made, name],
      reads: 0,
    });
  }

  // Also repeats the live timeout and protocol that config leaves out.
  const quick = settingsToSend<Properties>(QUICK, live, {}, wanted);
  const config = settingsToSend<Properties>(QUICK, {}, {}, wanted);
  const same = sameValue(
    observedSettings<Properties>(QUICK, live, wanted),
    config,
  );
  if (same) return;
  // Only a desktop that stops by itself has a timeout.
  if (quick.RunningMode !== "AUTO_STOP") {
    quick.RunningModeAutoStopTimeoutInMinutes =
      wanted.RunningModeAutoStopTimeoutInMinutes;
  }
  await send(quick);
}
