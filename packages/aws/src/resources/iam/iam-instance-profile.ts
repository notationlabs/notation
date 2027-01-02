// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { GetInstanceProfileOutput } from "@notation/blueprints-aws-iam";
import type { InstanceProfile } from "@notation/blueprints-aws-iam/instance-profile";
import { tagsValue } from "src/resources/tags";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { confirmDelete, createError, readError } from "./errors";

export type IAMInstanceProfileKey = { InstanceProfileName: string };

export type IAMInstanceProfileUpdateParams = {
  RoleName?: string | null;
  Tags?: Tags;
};

export type IAMInstanceProfileSchema = {
  Key: IAMInstanceProfileKey;
  CreateParams: IAMInstanceProfileKey &
    IAMInstanceProfileUpdateParams & { Path?: string };
  UpdateParams: IAMInstanceProfileUpdateParams;
  ReadResult: { Arn: string; InstanceProfileId: string };
};

const iamInstanceProfile = resource<IAMInstanceProfileSchema>({
  type: "aws/iam/IAMInstanceProfile",
  provider: "@notation/aws/resources",
  deletes: "permissions of the instances that use it",
  requireCreateResult: true,
  // Only a new name replaces a profile, so both can exist.
  replaceCreatesFirst: true,
  readLagsCreate: true,
});

const iamInstanceProfileSchema = iamInstanceProfile.defineSchema({
  InstanceProfileName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  Path: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(512),
      v.regex(
        /^\/([\x21-\x7E]+\/)?$/,
        "Expected a path that starts and ends with / and has no spaces",
      ),
    ),
    default: "/",
    rejectReplace: () =>
      "IAM can't change the path of an instance profile, and EC2 instances lose their role when the profile is deleted. Declare a profile with another ID and name instead, and move the instances to it.",
  },
  /** The role that the instances get. `null`, or no value, means none. */
  RoleName: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.string()),
    default: null,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  InstanceProfileId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * An instance profile, which gives the role in it to EC2 instances. Create
 * fails when a profile has the name, and deploy doesn't take it over. Delete
 * takes the role out of the profile first, and never deletes the role.
 *
 * Follows the blueprint `aws/iam/instance-profile` at version 1.0.0.
 */
export const IAMInstanceProfile = iamInstanceProfileSchema.defineOperations({
  create: async (params, context) => {
    const { InstanceProfileName, Path, RoleName } = params;
    // The context says that an earlier attempt of this create made the profile.
    const attempt = Number(context?.attempt ?? 0);
    if (attempt === 0) {
      try {
        await iamClient().createInstanceProfile({
          InstanceProfileName,
          Path,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw createError(error);
      }
    }
    if (RoleName == null) return;
    try {
      await setRole(InstanceProfileName, RoleName);
    } catch (error) {
      throw await newRoleError(InstanceProfileName, error, attempt + 1);
    }
  },

  // The path is left out, because it can't change.
  read: async ({ InstanceProfileName }) => {
    try {
      const profile = await getProfile(InstanceProfileName);
      return {
        InstanceProfileName,
        Arn: profile.Arn,
        InstanceProfileId: profile.InstanceProfileId,
        RoleName: roleOf(profile),
        Tags: tagsOfList(profile.Tags, "Key", "Value"),
      };
    } catch (error) {
      throw readError("IAMInstanceProfile", error);
    }
  },

  update: async ({ InstanceProfileName }, patch, params, _state, context) => {
    const iam = iamClient();
    if ("RoleName" in patch) {
      await changeRole(InstanceProfileName, params.RoleName ?? null, context);
    }
    try {
      if ("Tags" in patch) {
        const { Tags } = await getProfile(InstanceProfileName);
        await replaceTags(tagsOfList(Tags, "Key", "Value"), params.Tags ?? {}, {
          untag: (TagKeys) =>
            iam.untagInstanceProfile({ InstanceProfileName, TagKeys }),
          tag: (tags) =>
            iam.tagInstanceProfile({
              InstanceProfileName,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async ({ InstanceProfileName }) => {
    try {
      await setRole(InstanceProfileName, null);
    } catch (error) {
      const mapped = readError("IAMInstanceProfile", error);
      // The role or the profile can be gone. The delete below finds out.
      if (!ResourceNotFoundError.is(mapped)) throw mapped;
    }
    await confirmDelete(
      iamClient().deleteInstanceProfile({ InstanceProfileName }),
      `Remove the role from the instance profile ${InstanceProfileName}, then try again.`,
    );
  },
});

export type IAMInstanceProfileInstance = InstanceType<
  typeof IAMInstanceProfile
>;

type Profile = GetInstanceProfileOutput["InstanceProfile"];

async function getProfile(InstanceProfileName: string): Promise<Profile> {
  const output = await iamClient().getInstanceProfile({ InstanceProfileName });
  return output.InstanceProfile;
}

/** The name of the profile's role. A profile has at most one. */
function roleOf(profile: Profile): string | null {
  // The client's type leaves out the fields of a role.
  const roles = profile.Roles as InstanceProfile["Roles"];
  return roles?.[0]?.RoleName ?? null;
}

/**
 * Makes `wanted` the role of the profile. IAM can't swap roles in one call, so
 * it calls `onRemoved` with the old role once that one may be gone.
 */
async function setRole(
  InstanceProfileName: string,
  wanted: string | null,
  onRemoved: (role: string) => void = () => {},
): Promise<void> {
  const iam = iamClient();
  const current = roleOf(await getProfile(InstanceProfileName));
  if (current === wanted) return;
  if (current !== null) {
    try {
      await iam.removeRoleFromInstanceProfile({
        InstanceProfileName,
        RoleName: current,
      });
    } catch (error) {
      if (awsCallMayHaveTakenEffect(error)) onRemoved(current);
      throw error;
    }
    onRemoved(current);
  }
  if (wanted !== null) {
    await iam.addRoleToInstanceProfile({
      InstanceProfileName,
      RoleName: wanted,
    });
  }
}

/** How often to wait for a new role or profile that IAM doesn't find yet. */
const MAX_NOT_FOUND = 10;

/**
 * Changes the role in an update. If the new role can't be added, it adds the
 * old one again, because running instances depend on it. The context of a
 * repeated attempt names the old role, which the profile no longer shows.
 */
async function changeRole(
  InstanceProfileName: string,
  wanted: string | null,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const attempt = Number(context?.attempt ?? 0) + 1;
  let removedRole = (context?.removedRole ?? null) as string | null;
  try {
    await setRole(InstanceProfileName, wanted, (role) => {
      removedRole = role;
    });
  } catch (error) {
    if (wanted === null) throw mapToStandardError(error);
    const kind = matchError(error)?.kind;
    if (
      attempt < MAX_NOT_FOUND &&
      (kind === "retry" ||
        kind === "not found" ||
        awsCallMayHaveTakenEffect(error))
    ) {
      throw new ResourceOperationPendingError(
        `Waiting to add the role ${wanted} to the instance profile ${InstanceProfileName}`,
        {
          retryAfterMs: 2_000,
          cause: error,
          callbackContext: { attempt, removedRole },
        },
      );
    }
    if (removedRole === null) throw error;
    throw await restoreRole(InstanceProfileName, wanted, removedRole, error);
  }
}

/** Adds the old role again, and returns the error to throw for the update. */
async function restoreRole(
  InstanceProfileName: string,
  wanted: string,
  removedRole: string,
  error: unknown,
): Promise<Error> {
  const failed = `The role of the instance profile ${InstanceProfileName} could not be changed to ${wanted}: ${messageOf(error)}`;
  let reason = "";
  // Without metadata, the run may have lost its hold, as in `newRoleError`.
  if (errorMetadata(error)) {
    try {
      await iamClient().addRoleToInstanceProfile({
        InstanceProfileName,
        RoleName: removedRole,
      });
      return new Error(
        `${failed} Notation added the previous role ${removedRole} again.`,
        { cause: error },
      );
    } catch (restoreError) {
      reason = ` Adding it again failed: ${messageOf(restoreError)}`;
    }
  }
  return new Error(
    `${failed} The previous role ${removedRole} was removed, so the profile may have no role now, and its instances can lose their AWS permissions. Add a role to the profile, or fix the cause and deploy again.${reason}`,
    { cause: error },
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Returns the error to throw when a create made the profile, but couldn't add
 * its role. If IAM refused the role, it deletes the profile again, because the
 * next deploy couldn't tell who made it.
 */
async function newRoleError(
  InstanceProfileName: string,
  error: unknown,
  attempt: number,
): Promise<unknown> {
  const known = matchError(error);
  if (
    known?.kind === "retry" ||
    (known?.kind === "not found" && attempt < MAX_NOT_FOUND) ||
    awsCallMayHaveTakenEffect(error)
  ) {
    return new ResourceOperationPendingError(
      `Waiting to add the role to the new instance profile ${InstanceProfileName}`,
      { retryAfterMs: 2_000, cause: error, callbackContext: { attempt } },
    );
  }
  const message = messageOf(error);
  // Without metadata, the error isn't an answer of IAM. The run may have lost
  // its hold, so it must not change anything else.
  if (errorMetadata(error)) {
    try {
      await iamClient().deleteInstanceProfile({ InstanceProfileName });
      return new Error(
        `IAM didn't add the role to the new instance profile ${InstanceProfileName}, so Notation deleted the profile again: ${message}`,
        { cause: error },
      );
    } catch {
      // Reported below with the error that came first.
    }
  }
  return new ResourceCreationUnknownError(
    `The instance profile ${InstanceProfileName} was created, but its role was not added: ${message} The next deploy can't confirm that it owns the profile. Delete the profile before you deploy again.`,
    { cause: error },
  );
}
