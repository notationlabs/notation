// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateUserInput,
  DescribeUserOutput,
} from "@notation/blueprints-aws-transfer";
import { policyDocument } from "src/resources/iam/policy-document";
import { samePolicy } from "src/resources/s3-policy-document";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { change, orMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { withLiveMembers } from "src/resources/utils/live-members";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { transferFamilyClient } from "./client";
import {
  describeUser,
  remove,
  serverId,
  setTags,
  tagsOf,
  userName,
  type UserKey,
} from "./shared";

const values = (
  await optionalPackage(
    "transfer",
    () => import("@notation/blueprints-aws-transfer/user"),
  )
).values;

const path = v.pipe(
  v.string(),
  v.maxLength(1024),
  v.startsWith("/", "Expected a path that starts with /"),
);
const posixId = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(4_294_967_295),
);

const homeDirectoryMappings = v.pipe(
  v.array(
    v.strictObject({
      /** The path that the user sees. */
      Entry: path,
      /** Where it is, such as `/shop-uploads/ana`. */
      Target: path,
      Type: v.optional(v.picklist(values["HomeDirectoryMappings[].Type"])),
    }),
  ),
  v.minLength(1),
  v.maxLength(50_000),
);

const posixProfile = v.strictObject({
  Uid: posixId,
  Gid: posixId,
  SecondaryGids: v.optional(v.pipe(v.array(posixId), v.maxLength(16))),
});

type Settings = {
  Role: string;
  HomeDirectory?: string;
  HomeDirectoryType?: (typeof values)["HomeDirectoryType"][number];
  HomeDirectoryMappings?: v.InferOutput<typeof homeDirectoryMappings>;
  Policy?: PolicyDocument;
  PosixProfile?: v.InferOutput<typeof posixProfile>;
};

export type TransferFamilyUserUpdateParams = Settings & { Tags?: Tags };

export type TransferFamilyUserSchema = {
  Key: UserKey;
  CreateParams: UserKey & TransferFamilyUserUpdateParams;
  UpdateParams: TransferFamilyUserUpdateParams;
  ReadResult: { Arn: string };
};

const transferFamilyUser = resource<TransferFamilyUserSchema>({
  type: "aws/transfer/TransferFamilyUser",
  provider: "@notation/aws/resources/transfer",
  deletes: "the user's access and SSH keys",
  requireCreateResult: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;

const transferFamilyUserSchema = transferFamilyUser.defineSchema({
  /** A server that keeps its own users, which is `SERVICE_MANAGED`. */
  ServerId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: serverId,
  },
  UserName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: userName,
  },
  /** The ARN of the role that decides which files the user can reach. */
  Role: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(/^arn:.*role\/\S+$/, "Expected the ARN of a role"),
    ),
  },
  /** `LOGICAL` shows the user only `HomeDirectoryMappings`. */
  HomeDirectoryType: {
    ...optional,
    value: v.picklist(values.HomeDirectoryType),
  },
  /** The first folder of the user, such as `/shop-uploads/ana`. */
  HomeDirectory: { ...optional, value: path },
  HomeDirectoryMappings: { ...optional, value: homeDirectoryMappings },
  /** Limits what `Role` allows for this user. Only for files in S3. */
  Policy: { ...optional, value: policyDocument(2048) },
  /** The user and groups that own the files in Amazon EFS. */
  PosixProfile: { ...optional, value: posixProfile },
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

const SETTINGS = [
  "Role",
  "HomeDirectory",
  "HomeDirectoryType",
  "HomeDirectoryMappings",
  "Policy",
  "PosixProfile",
] as const satisfies readonly (keyof Settings)[];

type LiveUser = DescribeUserOutput["User"];

/**
 * Untested. Replacement is disabled. A user that a Transfer Family server keeps
 * itself. Create fails when the server has a user with the name, and deploy
 * doesn't take it over. Delete also removes the user's SSH keys, and succeeds
 * when the user is already gone. The files of the user stay.
 *
 * Follows the blueprint `aws/transfer/user` at version 1.0.0.
 */
export const TransferFamilyUser = transferFamilyUserSchema.defineOperations({
  create: async (params) => {
    const { ServerId, UserName } = params;
    const problem = invalidDirectory(params);
    if (problem) throw new Error(problem);
    if (await orMissing(describeUser(params))) {
      throw new Error(
        `The server ${ServerId} already has the user ${UserName}, and Notation can't confirm that this deployment created them. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`,
      );
    }
    const transferFamily = transferFamilyClient();
    try {
      await transferFamily.createUser({
        ServerId,
        UserName,
        ...request(params),
        Tags: tagList(params.Tags, "Key", "Value"),
      } as CreateUserInput);
    } catch (error) {
      const known = matchError(error, transferFamily.createUser);
      // Deploy takes over a resource that is reported as existing.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, _context, params) => {
    const live = await describeUser(key);
    const { Policy: _policy, ...observed } = observedSettings<Settings>(
      SETTINGS,
      live as unknown as Settings,
      params,
    );
    return {
      ServerId: key.ServerId,
      UserName: key.UserName,
      ...observed,
      ...(params?.Policy && { Policy: observedPolicy(live, params.Policy) }),
      Arn: live.Arn,
      Tags: tagsOf(live),
    };
  },

  // It isn't known whether AWS keeps a setting that an update leaves out, so the
  // request also has the live ones.
  update: async (key, patch, params, state) => {
    const { ServerId, UserName } = key;
    const live = await describeUser(key);
    if (SETTINGS.some((name) => name in patch)) {
      const problem = invalidDirectory(params) ?? removedSetting(params, patch);
      if (problem) throw new Error(problem);
      await change(() =>
        transferFamilyClient().updateUser({
          ServerId,
          UserName,
          ...request(params, live, state),
        }),
      );
    }
    if ("Tags" in patch) await setTags(live, params.Tags);
  },

  delete: ({ ServerId, UserName }) =>
    remove(() => transferFamilyClient().deleteUser({ ServerId, UserName })),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this TransferFamilyUser would delete the user's SSH keys. Declare another user with its own ID and name.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    const problem = invalidDirectory(desired);
    if (problem) return problem;
    const removed = SETTINGS.map((name) =>
      irrelevant(name, desired.HomeDirectoryType)
        ? undefined
        : // SecondaryGids is part of an object that AWS takes as a whole.
          removedMember(
            name === "PosixProfile" || name === "Policy"
              ? previous[name] && {}
              : previous[name],
            desired[name],
            name,
          ),
    ).find((path) => path !== undefined);
    return removed && keptMessage(removed);
  },
});

export type TransferFamilyUserInstance = InstanceType<
  typeof TransferFamilyUser
>;

const keptMessage = (name: string) =>
  `Notation can't confirm that AWS removes ${name} from a user, so the user could keep the old one. ${ADVICE[name] ?? "Set it to another value."}`;

const ADVICE: Record<string, string> = {
  HomeDirectoryType: 'Set it to "PATH", the default.',
  HomeDirectory: 'Set it to another folder, such as "/".',
  Policy:
    "Set it to a policy that allows everything, so that only Role limits the user.",
};

/** Whether AWS ignores a setting, because the user has the other kind of home. */
const irrelevant = (
  name: keyof Settings,
  type: Settings["HomeDirectoryType"],
): boolean =>
  (name === "HomeDirectory" && type === "LOGICAL") ||
  (name === "HomeDirectoryMappings" && type !== "LOGICAL");

/** The first setting that an update would have to remove. */
function removedSetting(params: Settings, patch: object): string | undefined {
  const name = SETTINGS.find(
    (name) =>
      name in patch &&
      params[name] === undefined &&
      !irrelevant(name, params.HomeDirectoryType),
  );
  return name && keptMessage(name);
}

/** Why the home directory settings don't go together. */
function invalidDirectory(params: Partial<Settings>): string | undefined {
  const { HomeDirectoryType, HomeDirectory, HomeDirectoryMappings } = params;
  if (isUnknownAfterApply(HomeDirectoryType)) return undefined;
  if (HomeDirectoryType !== "LOGICAL") {
    return HomeDirectoryMappings === undefined
      ? undefined
      : 'HomeDirectoryMappings need HomeDirectoryType "LOGICAL".';
  }
  if (HomeDirectoryMappings === undefined) {
    return 'HomeDirectoryType "LOGICAL" needs HomeDirectoryMappings.';
  }
  return HomeDirectory === undefined
    ? undefined
    : 'HomeDirectory is only for HomeDirectoryType "PATH". Map the entry "/" instead.';
}

/** The settings of config, and the live ones that config doesn't set. */
function request(
  params: Settings,
  live?: LiveUser,
  previous?: Partial<Settings>,
) {
  const type =
    params.HomeDirectoryType ??
    // Someone else can have switched the user to LOGICAL.
    (params.HomeDirectory ? live && "PATH" : live?.HomeDirectoryType);
  return {
    Role: params.Role,
    HomeDirectoryType: type,
    HomeDirectory:
      type === "LOGICAL"
        ? undefined
        : (params.HomeDirectory ?? live?.HomeDirectory),
    HomeDirectoryMappings:
      type === "LOGICAL"
        ? (params.HomeDirectoryMappings ?? live?.HomeDirectoryMappings)
        : undefined,
    Policy: params.Policy ? JSON.stringify(params.Policy) : live?.Policy,
    // Config can leave out the SecondaryGids.
    PosixProfile: params.PosixProfile
      ? withLiveMembers<NonNullable<Settings["PosixProfile"]>>(
          live?.PosixProfile,
          previous?.PosixProfile,
          params.PosixProfile,
        )
      : live?.PosixProfile,
  };
}

/** Returns the live session policy, or that of config if both mean the same. */
function observedPolicy(
  live: LiveUser,
  wanted: PolicyDocument,
): PolicyDocument | null {
  let document;
  try {
    document = JSON.parse(live.Policy ?? "null");
  } catch {
    // AWS stores any text, and this isn't the policy of config.
  }
  if (!document) return null;
  document.Statement = [document.Statement ?? []].flat();
  type Document = Parameters<typeof samePolicy>[0];
  return samePolicy(document, wanted as Document) ? wanted : document;
}
