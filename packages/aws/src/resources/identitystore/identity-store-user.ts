// Checking level: untested
import * as v from "valibot";
import { resource, ResourceCreationUnknownError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateUserInput,
  DescribeUserOutput,
  UpdateUserInput,
} from "@notation/blueprints-aws-identitystore";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { keepContext } from "src/resources/utils/wait";
import { identityStoreClient } from "./client";

const NAME = "IdentityStoreUser";

export type IdentityStoreUserKey = { IdentityStoreId: string; UserId: string };

type Attributes = Omit<CreateUserInput, "IdentityStoreId" | "Extensions"> & {
  UserName: string;
};

export type IdentityStoreUserUpdateParams = Attributes & {
  UserStatus?: "ENABLED" | "DISABLED";
};

export type IdentityStoreUserCreateParams = IdentityStoreUserUpdateParams & {
  IdentityStoreId: string;
};

export type IdentityStoreUserSchema = {
  Key: IdentityStoreUserKey;
  CreateParams: IdentityStoreUserCreateParams;
  UpdateParams: IdentityStoreUserUpdateParams;
  ReadResult: {};
};

/** The attributes that are one text, which an update can set. */
const TEXTS = [
  "UserName",
  "DisplayName",
  "NickName",
  "ProfileUrl",
  "UserType",
  "Title",
  "PreferredLanguage",
  "Locale",
  "Timezone",
  "Website",
  "Birthdate",
  "UserStatus",
] as const;

/** The blueprint doesn't say in which form an update takes their entries. */
const LISTS = [
  "Emails",
  "PhoneNumbers",
  "Addresses",
  "Roles",
  "Photos",
] as const;

const identityStoreUser = resource<IdentityStoreUserSchema>({
  type: "aws/identitystore/IdentityStoreUser",
  provider: "@notation/aws/resources/identitystore",
  deletes: "sign-in, profile and access",
  untested: true,
  // The blueprint doesn't say how soon a read finds a new user.
  readLagsCreate: true,
});

const text = v.pipe(v.string(), v.minLength(1), v.maxLength(1024));
const optionalText = v.optional(text);

/** Personal data, which plans and errors don't show. */
const personal = <const Value>(value: Value) =>
  ({
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value,
  }) as const;

const one = <Entry extends v.ObjectEntries>(entries: Entry) =>
  v.pipe(
    v.array(v.strictObject(entries)),
    v.length(1, "Expected one entry, because AWS accepts no more"),
  );

const typed = {
  Value: optionalText,
  Type: optionalText,
  Primary: v.optional(v.boolean()),
};

const identityStoreUserSchema = identityStoreUser.defineSchema({
  /** The ID of the identity store, such as `d-1234567890`, not its ARN. */
  IdentityStoreId: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(d-[0-9a-f]{10}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/,
        "Expected the ID of an identity store, such as d-1234567890",
      ),
    ),
  },
  /** The ID that a membership or an assignment needs. */
  UserId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name with which the user signs in. No other user can have it. */
  UserName: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\p{L}\p{M}\p{S}\p{N}\p{P}]{1,128}$/u,
        "Expected 1 to 128 characters without spaces",
      ),
    ),
  },
  Name: personal(
    v.strictObject({
      Formatted: optionalText,
      FamilyName: optionalText,
      GivenName: optionalText,
      MiddleName: optionalText,
      HonorificPrefix: optionalText,
      HonorificSuffix: optionalText,
    }),
  ),
  DisplayName: personal(text),
  NickName: personal(text),
  ProfileUrl: personal(text),
  /** Deploy can only set the lists when it creates the user. */
  Emails: personal(one(typed)),
  PhoneNumbers: personal(one(typed)),
  Addresses: personal(
    one({
      StreetAddress: optionalText,
      Locality: optionalText,
      Region: optionalText,
      PostalCode: optionalText,
      Country: optionalText,
      Formatted: optionalText,
      Type: optionalText,
      Primary: v.optional(v.boolean()),
    }),
  ),
  Roles: personal(one(typed)),
  Photos: personal(
    v.pipe(
      v.array(
        v.strictObject({
          Value: text,
          Type: optionalText,
          Display: optionalText,
          Primary: v.optional(v.boolean()),
        }),
      ),
      v.minLength(1),
      v.maxLength(3),
    ),
  ),
  UserType: personal(text),
  Title: personal(text),
  PreferredLanguage: personal(text),
  Locale: personal(text),
  Timezone: personal(text),
  Website: personal(text),
  /** The birthdate as `YYYY-MM-DD`. */
  Birthdate: personal(text),
  /** Whether the user can sign in. Deploy leaves it alone while it is unset. */
  UserStatus: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["ENABLED", "DISABLED"]),
  },
} as const);

/**
 * Untested. Replacement is disabled. A person who signs in through IAM Identity
 * Center. Create fails if another user has the name. Plans and errors hide the
 * personal data, and the state has only hashes of it.
 *
 * Follows the blueprint `aws/identitystore/user` at version 1.0.0.
 */
export const IdentityStoreUser = identityStoreUserSchema.defineOperations({
  create: (params, context) =>
    keepContext(context, async () => {
      const { IdentityStoreId, UserStatus } = params;
      const UserId = createdKey(context) ?? (await createUser(params));
      if (UserStatus !== undefined) {
        // AWS takes the status only in an update.
        await finishCreate(NAME, UserId, context, () =>
          identityStoreClient().updateUser({
            IdentityStoreId,
            UserId,
            Operations: operations({ UserStatus }, { UserStatus }),
          }),
        );
      }
      return { UserId };
    }),

  // Returns only what the config sets, so that no other personal data gets into
  // the state.
  read: async ({ IdentityStoreId, UserId }, _context, params) => {
    checkCreated(NAME, UserId);
    const live = await describe({ IdentityStoreId, UserId });
    const observed: Record<string, unknown> = {};
    for (const name of TEXTS) {
      if (params?.[name] !== undefined) observed[name] = live[name] ?? null;
    }
    for (const name of LISTS) {
      const wanted = params?.[name];
      if (wanted === undefined) continue;
      observed[name] = sameEntries(wanted, live[name])
        ? wanted
        : (live[name] ?? null);
    }
    if (params?.Name !== undefined) {
      observed.Name = onlyDeclared(live.Name ?? {}, params.Name);
    }
    return { IdentityStoreId, UserId, ...observed };
  },

  update: async ({ IdentityStoreId, UserId }, patch, params) => {
    const Operations = operations(patch, params);
    if (Operations.length > 0) {
      await change(() =>
        identityStoreClient().updateUser({
          IdentityStoreId,
          UserId,
          Operations,
        }),
      );
    }
    const changed = LISTS.filter(
      (name) => name in patch && params[name] !== undefined,
    );
    if (changed.length === 0) return;
    const live = await describe({ IdentityStoreId, UserId });
    const different = changed.filter(
      (name) => !sameEntries(params[name]!, live[name]),
    );
    if (different.length > 0) {
      throw new Error(
        `Deploy can only set ${different.join(" and ")} when it creates the user. Change the user in IAM Identity Center until they match your code, and deploy again. Or remove ${different.length > 1 ? "them" : "it"} from your code, and deploy leaves the user's as they are.`,
      );
    }
  },

  delete: ({ IdentityStoreId, UserId }) =>
    remove(() => identityStoreClient().deleteUser({ IdentityStoreId, UserId })),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this user deletes their sign-in, profile and access.";
    }
    if (!desired) return undefined;
    const removed =
      TEXTS.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      ) ??
      (previous.Name &&
        removedMember({ Name: previous.Name }, { Name: desired.Name }));
    return removed
      ? `AWS doesn't say how to remove ${removed} from a user. Set it to another value instead.`
      : undefined;
  },
});

export type IdentityStoreUserInstance = InstanceType<typeof IdentityStoreUser>;

async function createUser(
  params: IdentityStoreUserCreateParams,
): Promise<string> {
  const { UserStatus: _later, ...user } = params;
  let UserId: string | undefined;
  try {
    ({ UserId } = await identityStoreClient().createUser(user));
  } catch (error) {
    const known = matchError(error);
    if (known?.code === "ConflictException") {
      // The config gives the values, so the message only says where they are.
      throw new Error(
        `The identity store ${params.IdentityStoreId} already has a user with this UserName or email address, and Notation can't confirm that this deployment created them. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy stopped while it created the user, delete them in IAM Identity Center and deploy again.`,
        { cause: error },
      );
    }
    throw mapToStandardCreateError(error, { known });
  }
  if (!UserId) {
    throw new ResourceCreationUnknownError(
      "AWS returned no ID for the new user. Look for the user in IAM Identity Center before you deploy again.",
    );
  }
  return UserId;
}

const describe = ({
  IdentityStoreId,
  UserId,
}: IdentityStoreUserKey): Promise<DescribeUserOutput> =>
  readOrMissing(NAME, () =>
    identityStoreClient().describeUser({ IdentityStoreId, UserId }),
  );

/** AWS names an attribute as the API does, but with a small first letter. */
const pathOf = (name: string) => name[0]!.toLowerCase() + name.slice(1);

/** Returns what an update has to set. Other attributes keep their values. */
function operations(
  patch: object,
  params: Partial<IdentityStoreUserUpdateParams>,
): UpdateUserInput["Operations"] {
  const names =
    "Name" in patch
      ? Object.entries(params.Name ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))
      : [];
  return [
    ...TEXTS.filter((name) => name in patch).map(
      (name) => [pathOf(name), params[name]] as const,
    ),
    ...names.map(([name, value]) => [`name.${pathOf(name)}`, value] as const),
  ].flatMap(([AttributePath, AttributeValue]) =>
    AttributeValue === undefined ? [] : [{ AttributePath, AttributeValue }],
  );
}

type Entry = Record<string, string | boolean | undefined>;

/**
 * Whether the user has just the entries of the config. An entry of the user can
 * have more members, because AWS could fill them in, and leaves out a `Primary`
 * that is false.
 */
function sameEntries(wanted: Entry[], live: Entry[] | undefined): boolean {
  const left = [...(live ?? [])];
  return (
    left.length === wanted.length &&
    wanted.every((entry) => {
      const at = left.findIndex((other) =>
        Object.entries(entry).every(
          ([name, value]) =>
            (other[name] || undefined) === (value || undefined),
        ),
      );
      if (at === -1) return false;
      left.splice(at, 1);
      return true;
    })
  );
}
