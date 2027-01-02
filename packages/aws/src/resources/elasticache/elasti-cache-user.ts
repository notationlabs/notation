// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeUsersOutput } from "@notation/blueprints-aws-elasticache";
import type { User } from "@notation/blueprints-aws-elasticache/user";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { elastiCacheClient } from "./client";
import {
  cacheName,
  checkAccessSettled,
  deleteAccess,
  readTags,
  sendChange,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "elasticache",
    () => import("@notation/blueprints-aws-elasticache/user"),
  )
).values;

const authenticationTypes = values["AuthenticationMode.Type"];
type AuthenticationType = (typeof authenticationTypes)[number];

export type ElastiCacheUserKey = { UserId: string };

export type ElastiCacheUserUpdateParams = {
  Engine: "valkey" | "redis";
  AccessString: string;
  AuthenticationMode: { Type: AuthenticationType };
  Passwords?: string[];
  Tags?: Tags;
};

export type ElastiCacheUserCreateParams = ElastiCacheUserKey &
  ElastiCacheUserUpdateParams & { UserName: string };

export type ElastiCacheUserSchema = {
  Key: ElastiCacheUserKey;
  CreateParams: ElastiCacheUserCreateParams;
  UpdateParams: ElastiCacheUserUpdateParams;
  ReadResult: { ARN: string };
};

const elastiCacheUser = resource<ElastiCacheUserSchema>({
  type: "aws/elasticache/ElastiCacheUser",
  provider: "@notation/aws/resources/elasticache",
  deletes: "access of the clients that sign in as this user",
  requireCreateResult: true,
  untested: true,
});

const PASSWORD_ADVICE =
  "Each of Passwords must come from a credential source, such as sources.Env, because Notation would store a plain string in its state.";

/**
 * Accepts only credentials, which Notation replaces before this runs. So a
 * string here is a password that the state would hold as plain text.
 */
const passwords = v.pipe(
  v.array(v.unknown()),
  v.minLength(1),
  v.maxLength(2),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const input = dataset.value;
    // The message of an issue is hidden for a sensitive param, so this throws.
    // An error is ignored if the list also has a credential.
    if (input.every((entry) => typeof entry === "string")) {
      throw new Error(PASSWORD_ADVICE);
    }
    for (const [key, value] of input.entries()) {
      if (typeof value !== "string") continue;
      addIssue({
        message: PASSWORD_ADVICE,
        path: [{ type: "array", origin: "value", input, key, value }],
      });
    }
  }),
) as unknown as v.GenericSchema<string[]>;

const tokensOf = (accessString: string) => accessString.trim().split(/\s+/);

/** The rules that hold a password or its hash, or that change passwords. */
const isPasswordRule = (token: string) =>
  /^\(?([<>#!]|(nopass|resetpass|reset)\)?$)/i.test(token);

const elastiCacheUserSchema = elastiCacheUser.defineSchema({
  UserId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: cacheName(40),
  },
  /** The name that clients sign in with. */
  UserName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
    rejectReplace: () =>
      "ElastiCache can't change the UserName of a user. Set it back, or declare another user with its own ID and UserId, add it to the user group, and then remove this one.",
  },
  Engine: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["valkey", "redis"]),
  },
  /** What the user can do, as rules such as `on ~shop:* +@read`. */
  AccessString: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(/\S/, "Expected at least one rule"),
      v.check(
        (rules) => !tokensOf(rules).some(isPasswordRule),
        "An access string can't set a password or contain reset, because Notation would store it in its state. Use AuthenticationMode and Passwords instead",
      ),
    ),
  },
  /** How clients prove who they are. */
  AuthenticationMode: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({ Type: v.picklist(authenticationTypes) }),
  },
  /** One or two passwords, which must come from a credential source. */
  Passwords: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: passwords,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

const elastiCacheUserOperations = elastiCacheUserSchema.defineOperations({
  create: async (params) => {
    const problem = invalidSettings(params);
    if (problem) throw new Error(problem);
    const { UserId, UserName, Engine, AccessString, Tags } = params;
    if (await findUser(UserId)) {
      throw new Error(
        `Refusing to take over an existing ElastiCache user with the ID ${UserId}. Choose another ID.`,
      );
    }
    const elastiCache = elastiCacheClient();
    try {
      await elastiCache.createUser({
        UserId,
        UserName,
        Engine,
        AccessString,
        AuthenticationMode: authenticationRequest(params),
        Tags: tagList(Tags, "Key", "Value"),
      });
    } catch (error) {
      const known = matchError(error, elastiCache.createUser);
      // Deploy takes over a resource that is reported as existing.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  // UserName can't change, so it is left out.
  read: async ({ UserId }, context, params) => {
    const live = await readUser(UserId);
    checkAccessSettled(nameOf(UserId), live.Status, context);
    return {
      UserId,
      Engine: live.Engine,
      AccessString: observedAccess(params?.AccessString, live.AccessString),
      AuthenticationMode: { Type: liveType(live) },
      ...(params?.Passwords !== undefined && {
        Passwords: hasPasswords(live, params.Passwords)
          ? params.Passwords
          : null,
      }),
      ARN: live.ARN,
      Tags: await readTags(tagTarget(live.ARN, "ARN")),
    };
  },

  update: async ({ UserId }, patch, params, _state, context) =>
    keepContext(context, async () => {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      const user = nameOf(UserId);
      const live = await readUser(UserId);
      checkAccessSettled(user, live.Status, context);
      if (!context?.modified) {
        const request = {
          ...("Engine" in patch &&
            params.Engine !== live.Engine && { Engine: params.Engine }),
          ...("AccessString" in patch &&
            observedAccess(params.AccessString, live.AccessString) !==
              params.AccessString && { AccessString: params.AccessString }),
          // ElastiCache never returns the passwords, so a patch with them
          // always sends them.
          ...((("Passwords" in patch && params.Passwords !== undefined) ||
            ("AuthenticationMode" in patch &&
              liveType(live) !== params.AuthenticationMode.Type)) && {
            AuthenticationMode: authenticationRequest(params),
          }),
        };
        if (Object.keys(request).length > 0) {
          await sendChange(user, context, () =>
            elastiCacheClient().modifyUser({ UserId, ...request }),
          );
          throw waiting(`ElastiCache to update ${user}`, context, {
            modified: true,
          });
        }
      }
      if ("Tags" in patch) await writeTags(live.ARN, params.Tags);
    }),

  delete: async ({ UserId }, _state, context) =>
    deleteAccess(nameOf(UserId), context, {
      missing: "UserNotFoundFault",
      readStatus: async () => (await findUser(UserId))?.Status,
      remove: async () => {
        const elastiCache = elastiCacheClient();
        try {
          await elastiCache.deleteUser({ UserId });
        } catch (error) {
          if (
            matchError(error, elastiCache.deleteUser)?.code !==
            "DefaultUserAssociatedToUserGroupFault"
          ) {
            throw error;
          }
          throw new ResourceDeletionRefusedError(
            `ElastiCache can't delete the user ${UserId}, because it is the default user of a user group. Replace it in the group, or delete the group first.`,
            { cause: error },
          );
        }
      },
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this ElastiCacheUser would cut off the clients that sign in as this user.";
    }
    if (!desired) return undefined;
    if (previous.Engine === "valkey" && desired.Engine === "redis") {
      return "It isn't known whether ElastiCache can change a user from valkey back to redis. Set Engine to valkey, or declare another user with its own ID and UserId.";
    }
    return invalidSettings(desired);
  },
});

/**
 * Untested. Replacement is disabled. A Valkey or Redis OSS user, with the
 * commands and keys that it can use. Create fails when a user has the ID, and
 * deploy doesn't take it over.
 *
 * Follows the blueprint `aws/elasticache/user` at version 1.0.0.
 */
export const ElastiCacheUser = refuseCredentials(elastiCacheUserOperations, {
  allowed: ["Passwords"],
  reason:
    "Notation would store it in its state. Only Passwords can take credentials.",
});

export type ElastiCacheUserInstance = InstanceType<typeof ElastiCacheUser>;

type Params = ElastiCacheUserCreateParams;
/** The client's type leaves out the fields of `Authentication`. */
type LiveUser = Omit<DescribeUsersOutput["Users"][number], "Authentication"> &
  Pick<User, "Authentication">;

const nameOf = (UserId: string) => `the user ${UserId}`;

async function findUser(UserId: string): Promise<LiveUser | undefined> {
  const elastiCache = elastiCacheClient();
  try {
    return await findEntry(
      async (Marker) => {
        const page = await elastiCache.describeUsers({ UserId, Marker });
        return { entries: page.Users as LiveUser[], next: page.Marker };
      },
      (entry) => [entry.UserId],
      [UserId],
    );
  } catch (error) {
    const known = matchError(error, elastiCache.describeUsers);
    // A missing service-linked role is also of the kind "not found".
    if (known?.code === "UserNotFoundFault") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readUser(UserId: string): Promise<LiveUser> {
  const live = await findUser(UserId);
  if (!live) throw new ResourceNotFoundError("ElastiCacheUser was not found");
  return live;
}

/**
 * ElastiCache takes only the whole list of passwords. Deploy gives an update
 * no value for a credential that is unchanged at its place in the list, so the
 * request would remove that password.
 */
function authenticationRequest({ AuthenticationMode, Passwords }: Params) {
  if (AuthenticationMode.Type !== "password") {
    return { Type: AuthenticationMode.Type };
  }
  // A string check, because the list of an update can have missing entries.
  if (Passwords?.some((password) => typeof password !== "string")) {
    throw new Error(
      "Deploy has to send all Passwords of a user together, but one of them is unchanged at its place in the list, so deploy has no value for it. To add a password, put the new one first, as in [new, old]. Otherwise, raise the version of the source of every password, and deploy again.",
    );
  }
  return { Type: AuthenticationMode.Type, Passwords };
}

/** A read names one of the types in another way than a request does. */
function liveType(live: LiveUser): AuthenticationType | undefined {
  const type = live.Authentication?.Type;
  return type === "no-password" ? "no-password-required" : type;
}

/** ElastiCache returns only how many passwords there are. */
const hasPasswords = (live: LiveUser, wanted: string[]) =>
  live.Authentication?.Type === "password" &&
  (live.Authentication.PasswordCount ?? wanted.length) === wanted.length;

/**
 * Returns the access string of config if the live one has the same rules. A
 * service can add `-@all` and `resetchannels` in front of the rules that allow
 * something. There they only repeat that nothing is allowed yet, so a live
 * string with more of them isn't a change.
 */
function observedAccess(wanted: string | undefined, live: string): string {
  if (wanted === undefined) return live;
  const rules = tokensOf(wanted);
  let next = 0;
  let commands = false;
  let channels = false;
  for (const token of tokensOf(live)) {
    if (token === rules[next]) {
      next += 1;
      const selector = token.startsWith("(");
      commands ||= selector || /^(\+|allcommands$)/i.test(token);
      channels ||= selector || /^(&|allchannels$)/i.test(token);
    } else if (
      !(token === "-@all" && !commands) &&
      !(token === "resetchannels" && !channels)
    ) {
      return live;
    }
  }
  return next === rules.length ? wanted : live;
}

/** Why the settings don't go together, as far as they are known. */
function invalidSettings(params: Params): string | undefined {
  const type = params.AuthenticationMode?.Type;
  if (typeof type !== "string") return undefined;
  if (type === "password" && params.Passwords === undefined) {
    return 'AuthenticationMode "password" needs Passwords.';
  }
  if (type !== "password" && params.Passwords !== undefined) {
    return `AuthenticationMode "${type}" has no Passwords. Remove them, or set the type to "password".`;
  }
  return type === "iam" &&
    typeof params.UserName === "string" &&
    typeof params.UserId === "string" &&
    params.UserName !== params.UserId
    ? 'AuthenticationMode "iam" needs a UserName that equals the UserId.'
    : undefined;
}
