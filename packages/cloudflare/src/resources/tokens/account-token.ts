// Checking level: standard

import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import { matchError, type ErrorEntry } from "@notation/blueprints-core";
import type {
  CreateAccountTokenInput,
  GetAccountTokenOutput,
} from "@notation/blueprints-cloudflare/tokens";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { sortedJson } from "@notation/utils";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { tokens } from "src/api/tokens";

const TOKEN_NAME_MAX_LENGTH = 120;

/**
 * The resources that a policy applies to: each key maps to `*`, or to a map
 * of resource names below the key, each mapped to `*`.
 */
const resourcesSchema = v.record(
  v.string(),
  v.union([v.string(), v.record(v.string(), v.string())]),
);

type TokenResources = v.InferOutput<typeof resourcesSchema>;

const policySchema = v.strictObject({
  effect: v.picklist(["allow", "deny"]),
  /**
   * The names of the permission groups, as Cloudflare lists them, such as
   * `Workers Scripts Write`. `deriveParams` replaces each name with its ID.
   */
  permissionGroups: v.pipe(
    v.array(v.pipe(v.string(), v.nonEmpty())),
    v.minLength(1),
  ),
  /**
   * The resources that the policy applies to, such as
   * `{ "com.cloudflare.api.account.<account id>": "*" }`.
   */
  resources: resourcesSchema,
});

export type AccountTokenPolicy = v.InferOutput<typeof policySchema>;

const conditionSchema = v.strictObject({
  /** The client IP ranges, in CIDR notation, that may or may not use the token. */
  requestIp: v.optional(
    v.strictObject({
      in: v.optional(v.array(v.string())),
      notIn: v.optional(v.array(v.string())),
    }),
  ),
});

export type AccountTokenCondition = v.InferOutput<typeof conditionSchema>;

// An ISO 8601 time in UTC, with or without milliseconds. Cloudflare refuses
// milliseconds, and returns a time as it was sent (blueprint
// `cloudflare/tokens/account-token` 2.3.0, `expires_on` and `not_before`), so
// `deriveParams` drops them.
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const timestampSchema = v.pipe(
  v.string(),
  v.regex(
    timestampPattern,
    "Use an ISO 8601 time in UTC, such as 2027-01-01T00:00:00Z",
  ),
  // The check passes a time in another format, which the regex reports.
  // `Date` reads a day past the end of the month as a day in the next month,
  // so the check compares the parsed time with the input.
  v.check(
    (time) =>
      !timestampPattern.test(time) ||
      (!Number.isNaN(Date.parse(time)) &&
        toSeconds(time) === `${time.slice(0, 19)}Z`),
    "Use a date and time that exist, such as 2027-02-28T00:00:00Z",
  ),
);

type AccountTokenParams = {
  AccountId: string;
  Name: string;
  Policies: AccountTokenPolicy[];
  Condition?: AccountTokenCondition;
  ExpiresOn?: string;
  NotBefore?: string;
};

export type AccountTokenSchema = {
  Key: { AccountId: string; TokenId: string };
  CreateParams: AccountTokenParams;
  UpdateParams: Pick<
    AccountTokenParams,
    "Name" | "Policies" | "Condition" | "ExpiresOn" | "NotBefore"
  >;
  ReadResult: {};
};

const accountToken = resource<AccountTokenSchema>({
  type: "cloudflare/tokens/AccountToken",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const accountTokenSchema = accountToken.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    // Cloudflare accepts a name of only whitespace but doesn't keep it: the
    // token reads `null` as its name after a create, and an update keeps the
    // old name (blueprint 2.4.0), so every deploy would plan a rename.
    value: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(TOKEN_NAME_MAX_LENGTH),
      v.check(
        (name) => name.trim() !== "",
        "Give the token a name that isn't only whitespace",
      ),
    ),
    physicalName: { maxLength: TOKEN_NAME_MAX_LENGTH },
  },
  Policies: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.array(policySchema), v.minLength(1)),
  },
  Condition: {
    propertyType: "param",
    presence: "optional",
    value: conditionSchema,
  },
  /**
   * The time from which Cloudflare rejects the token. Use a fixed time. A
   * time computed at deploy, such as a year from now, changes on every
   * deploy, so every deploy updates the token.
   */
  ExpiresOn: {
    propertyType: "param",
    presence: "optional",
    value: timestampSchema,
  },
  /** The time before which Cloudflare rejects the token. */
  NotBefore: {
    propertyType: "param",
    presence: "optional",
    value: timestampSchema,
  },
  TokenId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The token's value. Cloudflare returns it when it creates the token and
   * when it rolls it, and never otherwise.
   */
  Value: { propertyType: "credential", value: v.string() },
} as const);

/**
 * An account-owned API token, which deploy names
 * `<app>--<stage>--<id>-<instance>`. Its value is the credential `Value`, which
 * another resource takes with `token.credentials.Value`. State never holds
 * the value.
 *
 * A create with an unknown outcome fails the deploy, and the next deploy
 * creates the token again. A token that the failed create made has a value
 * that is lost, and deploy leaves it in the account, because Cloudflare
 * doesn't keep token names unique, so deploy can't tell that token from
 * another with the same name. The error names the token, so that you can
 * delete a token that the deployment doesn't track. A change to the name,
 * the policies, the condition or the times updates the token in place, and
 * the token keeps its value. When a resource that takes the value needs it
 * and deploy no longer holds it, deploy rolls the token.
 *
 * A create with an `ExpiresOn` in the past fails before it calls Cloudflare,
 * as Cloudflare would make a token that is already expired.
 *
 * A change made in the dashboard to the name, the policies or the IP ranges
 * is seen as drift, and the deploy updates the token back to the config. A
 * removed expiry or not-before time is not seen as drift. Deploy keeps IP
 * ranges and times that were added to a token whose config has none, until you
 * add them to the config and remove them again. The read doesn't
 * check the token's status, so a token that is disabled in the dashboard
 * stays disabled.
 *
 * Follows the blueprint `cloudflare/tokens/account-token` at version 2.9.4.
 */
export const AccountToken = accountTokenSchema.defineOperations({
  // There is no `find`. A token found by its name could be a token that
  // another deployment or a person made, as Cloudflare doesn't keep names
  // unique (blueprint 2.3.0, `identity`), and a token that the create made
  // can't be taken over, as its value is lost. So an unknown outcome stays
  // unknown.
  create: async (params) => {
    checkExpiresOn(params.ExpiresOn);
    checkResources(params.Policies);
    let token: { id: string; value: string };
    try {
      token = await tokens.createAccountToken({
        account_id: params.AccountId,
        ...tokenRequest(params),
      });
    } catch (error) {
      const matched = matchError(error, tokens.createAccountToken);
      // The blueprint says that a call refused with code 1001 may have
      // applied, because of an update that `checkResources` refuses. A refused
      // create makes no token.
      const known =
        matched?.kind === "invalid input"
          ? { ...matched, callMayHaveApplied: false }
          : matched;
      const mapped =
        permissionError(error, known) ??
        mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      throw new ResourceCreationUnknownError(
        `${mapped.message.replace(/\.$/, "")}. If Cloudflare created the API token "${params.Name}", its value is lost, and deploy doesn't delete it, because another token can have the same name. The next deploy creates the token again. Delete a token with this name that the deployment doesn't track.`,
        { cause: mapped },
      );
    }
    return { TokenId: token.id, Value: token.value };
  },

  rotate: {
    Value: async (key) => {
      try {
        return await tokens.rollAccountToken(keyRequest(key));
      } catch (error) {
        const known = matchError(error, tokens.rollAccountToken);
        throw (
          permissionError(error, known) ?? mapToStandardError(error, { known })
        );
      }
    },
  },

  // Leaves out a limit that the config doesn't have, so that the state shows
  // which limits an update can remove.
  read: async (key, _context, params) => {
    let token: GetAccountTokenOutput;
    try {
      token = await tokens.getAccountToken(keyRequest(key));
    } catch (error) {
      const known = matchError(error, tokens.getAccountToken);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("API token was not found");
      }
      throw (
        permissionError(error, known) ?? mapToStandardError(error, { known })
      );
    }
    return {
      ...key,
      Name: token.name,
      Policies: sortedPolicies(
        token.policies.map((policy) => ({
          effect: policy.effect,
          permissionGroups: policy.permission_groups.map(({ id }) => id),
          resources: v.parse(resourcesSchema, policy.resources),
        })),
      ),
      ...(token.expires_on &&
        (!params || params.ExpiresOn) && { ExpiresOn: token.expires_on }),
      ...(token.not_before &&
        (!params || params.NotBefore) && { NotBefore: token.not_before }),
      // `{}` and not undefined, so that drift is seen when the IP ranges
      // are removed in the dashboard. A config without a condition is not
      // compared.
      Condition: sortedCondition(readCondition(token, params)) ?? {},
    };
  },

  // A PUT keeps what it leaves out, so the update sends only what changes.
  // Otherwise it could undo a limit that someone else has made tighter. An empty
  // condition and null times remove them from the token (blueprint 2.3.0,
  // `unsetRequest` of `condition`, `expires_on` and `not_before`). After an
  // update that failed, `patch` can name a limit that the config never had. So
  // the update removes only a limit that is in the state.
  update: async (key, patch, params, state) => {
    checkResources(params.Policies);
    const last = state as Partial<AccountTokenParams>;
    const { name, policies } = tokenRequest(params);
    try {
      const needsLive =
        "Condition" in patch || params.ExpiresOn || params.NotBefore;
      const live = needsLive
        ? await tokens.getAccountToken(keyRequest(key))
        : undefined;
      const time = (
        name: "ExpiresOn" | "NotBefore",
        current: string | null | undefined,
      ) => {
        if (name in patch)
          return params[name] ?? (last[name] ? null : undefined);
        // `read` doesn't report a time that someone else has removed.
        return current ? undefined : params[name];
      };
      const condition =
        live && "Condition" in patch
          ? nextCondition(readCondition(live), last.Condition, params.Condition)
          : undefined;
      await tokens.updateAccountToken({
        ...keyRequest(key),
        name,
        policies: "Policies" in patch ? policies : undefined,
        condition,
        expires_on: time("ExpiresOn", live?.expires_on),
        not_before: time("NotBefore", live?.not_before),
      });
    } catch (error) {
      const known = matchError(error, tokens.updateAccountToken);
      throw (
        permissionError(error, known) ?? mapToStandardError(error, { known })
      );
    }
  },

  delete: async (key) => {
    try {
      await tokens.deleteAccountToken(keyRequest(key));
    } catch (error) {
      const known = matchError(error, tokens.deleteAccountToken);
      if (known?.kind === "not found") return;
      throw (
        permissionError(error, known) ?? mapToStandardError(error, { known })
      );
    }
  },

  deriveParams: async ({ config }) => {
    const AccountId = accountId();
    const Policies = await resolvePolicies(AccountId, config.Policies!);
    const derived: Partial<AccountTokenParams> = {
      Policies,
      Condition: sortedCondition(config.Condition),
    };
    for (const field of ["ExpiresOn", "NotBefore"] as const) {
      const time = config[field];
      if (time) derived[field] = toSeconds(time);
    }
    // The cast keeps the derived values out of the declared return type, so
    // that config keeps Policies with the groups' names.
    return { AccountId, ...derived } as { AccountId: string };
  },
});

export type AccountTokenInstance = InstanceType<typeof AccountToken>;

const keyRequest = (key: AccountTokenSchema["Key"]) => ({
  account_id: key.AccountId,
  token_id: key.TokenId,
});

/** The members of a create's request, which a PUT also sends. */
const tokenRequest = (
  params: Omit<AccountTokenParams, "AccountId">,
): Omit<CreateAccountTokenInput, "account_id"> => ({
  name: params.Name,
  policies: params.Policies.map((policy) => ({
    effect: policy.effect,
    permission_groups: policy.permissionGroups.map((id) => ({ id })),
    resources: policy.resources,
  })),
  condition: conditionRequest(params.Condition),
  expires_on: params.ExpiresOn,
  not_before: params.NotBefore,
});

type ConditionRequest = NonNullable<CreateAccountTokenInput["condition"]>;

const conditionRequest = (
  condition: AccountTokenCondition | undefined,
): ConditionRequest | undefined =>
  condition?.requestIp && {
    request_ip: {
      in: condition.requestIp.in,
      not_in: condition.requestIp.notIn,
    },
  };

/** Returns the IP ranges, without a list that `params` don't have. */
function readCondition(
  token: GetAccountTokenOutput,
  params?: Partial<AccountTokenParams>,
): AccountTokenCondition {
  const has = (list: "in" | "notIn") =>
    !params || params.Condition?.requestIp?.[list];
  const ranges = token.condition?.request_ip;
  return {
    requestIp: {
      in: has("in") ? ranges?.in : undefined,
      notIn: has("notIn") ? ranges?.not_in : undefined,
    },
  };
}

/**
 * Returns the condition for an update, which replaces the whole condition. Keeps
 * the live value of a list of IP ranges that the config hasn't changed, because
 * someone else could have made it stricter.
 */
function nextCondition(
  live: AccountTokenCondition,
  last: AccountTokenCondition | undefined,
  next: AccountTokenCondition | undefined,
): ConditionRequest {
  const sorted = (ranges?: string[]) => ranges && [...ranges].sort();
  const isSame = (list: "in" | "notIn") =>
    isDeepStrictEqual(
      sorted(last?.requestIp?.[list]),
      sorted(next?.requestIp?.[list]),
    );
  // Otherwise the update repairs drift, or finishes an update that failed.
  const isChanged = !isSame("in") || !isSame("notIn");
  const ranges = (list: "in" | "notIn") => {
    const [from, to] = [live.requestIp?.[list], next?.requestIp?.[list]];
    if (to) return isChanged && isSame(list) ? (from ?? to) : to;
    return last?.requestIp?.[list] ? undefined : from;
  };
  const condition = { requestIp: { in: ranges("in"), notIn: ranges("notIn") } };
  return conditionRequest(sortedCondition(condition)) ?? {};
}

/**
 * Throws for an `ExpiresOn` that has passed. Cloudflare creates such a token
 * expired, with a value that it refuses. It answers 404 to a read of the token
 * when the time is years ago, but not when it is a minute ago (blueprint
 * 2.9.4, `expires_on`).
 * A PUT refuses such a time with a message that says what to do.
 */
function checkExpiresOn(expiresOn: string | undefined) {
  if (expiresOn && Date.parse(expiresOn) <= Date.now()) {
    throw new Error(
      `ExpiresOn is ${expiresOn}, which has passed. Cloudflare would create the API token already expired. Set ExpiresOn to a time in the future, or remove it.`,
    );
  }
}

/**
 * Throws for a policy that maps a resource to an empty map. Cloudflare
 * answers such a create with 500 and `unhandled server error`, which doesn't
 * say what to change. It refuses such an update too, but applies its other
 * changes, such as a new name, and keeps the old policies (blueprint 2.9.4,
 * `policies[].resources`).
 */
function checkResources(policies: AccountTokenPolicy[]) {
  for (const policy of policies) {
    for (const [key, value] of Object.entries(policy.resources)) {
      if (typeof value === "object" && Object.keys(value).length === 0) {
        throw new Error(
          `A policy maps the resource "${key}" to an empty map. Map it to "*", or to a map of at least one resource below it, such as { "com.cloudflare.api.account.zone.*": "*" }.`,
        );
      }
    }
  }
}

/**
 * Returns an error that names the permission that deploy's API token needs,
 * for a call that Cloudflare refused with 403 and code 9109. Cloudflare's
 * message, such as `Unauthorized to access requested resource`, doesn't name
 * it. Every call of a token needs Account API Tokens Write, or Read for a
 * read (blueprint 2.3.0, `permission` of each call).
 */
function permissionError(
  error: unknown,
  known: ErrorEntry | undefined,
): Error | undefined {
  if (known?.kind !== "permission" || known.code !== "9109") return undefined;
  const message = error instanceof Error ? error.message : String(error);
  return new Error(
    `${message.replace(/\.$/, "")}. The API token in CLOUDFLARE_API_TOKEN needs the Account API Tokens: Edit permission on the account in CLOUDFLARE_ACCOUNT_ID.`,
    { cause: error },
  );
}

/** The policies, with each permission group's name replaced by its ID. */
async function resolvePolicies(
  account: string,
  policies: AccountTokenPolicy[],
): Promise<AccountTokenPolicy[]> {
  const resolved = policies.map(async (policy) => ({
    ...policy,
    permissionGroups: await Promise.all(
      policy.permissionGroups.map((name) =>
        groupId(account, name, policy.resources),
      ),
    ),
  }));
  return sortedPolicies(await Promise.all(resolved));
}

/**
 * Returns the ID of the permission group with the name. Two groups can share
 * a name with different scopes (blueprint 2.3.0, `GET
 * .../tokens/permission_groups`), so a shared name is picked by the scope of
 * the policy's resources. A resource's scope is its key without the last
 * part, or for an account that holds zones, the scope of the zones.
 */
async function groupId(
  account: string,
  name: string,
  resources: TokenResources,
): Promise<string> {
  // The `name` filter matches a group's name exactly and with case.
  let groups;
  try {
    groups = await tokens.listPermissionGroups({ account_id: account, name });
  } catch (error) {
    const known = matchError(error, tokens.listPermissionGroups);
    throw permissionError(error, known) ?? mapToStandardError(error, { known });
  }
  const scopes = Object.entries(resources)
    .flatMap(([key, value]) =>
      typeof value === "object" ? Object.keys(value) : [key],
    )
    .map((key) => key.slice(0, key.lastIndexOf(".")));
  const fits = groups.filter((group) =>
    scopes.every((scope) => group.scopes.includes(scope)),
  );
  if (groups.length === 1 || fits.length === 1) {
    const group = (fits[0] ?? groups[0])!;
    // Cloudflare refuses a group that isn't selectable with 1001, "sub-token
    // is not allowed to have permissions to manage other tokens", which
    // doesn't name the group (blueprint 2.3.0).
    if (!group.is_selectable) {
      throw new Error(
        `Cloudflare doesn't let a token that the API creates be granted the API token permission group "${name}". Remove it from the token's policies.`,
      );
    }
    return group.id;
  }
  throw new Error(
    groups.length === 0
      ? `Cloudflare has no API token permission group named "${name}". Use the name that the dashboard shows when you create a token, such as "Workers Scripts Write".`
      : `More than one API token permission group is named "${name}", and the scope of the policy's resources doesn't pick one: ${groups.map((group) => `${group.id} (${group.scopes.join(", ")})`).join(", ")}. Give each scope its own policy.`,
  );
}

/**
 * Sorts the policies, and the permission groups in each one, and keeps each
 * group once, so that the order that Cloudflare returns them in is not seen
 * as a change. GET returns the policies in the reverse of the order sent,
 * and keeps a group listed twice once (blueprint 2.3.0, `policies`).
 */
export function sortedPolicies(
  policies: AccountTokenPolicy[],
): AccountTokenPolicy[] {
  return policies
    .map((policy) => ({
      ...policy,
      permissionGroups: [...new Set(policy.permissionGroups)].sort(),
    }))
    .sort((a, b) => compare(sortedJson.encode(a), sortedJson.encode(b)));
}

/**
 * Sorts the IP ranges, and leaves out empty lists. Returns `undefined` for a
 * condition with no ranges. An empty `in` or `not_in` doesn't restrict the
 * token, as no condition doesn't (blueprint 2.3.0,
 * `condition.request_ip`).
 */
export function sortedCondition(
  condition: AccountTokenCondition | undefined,
): AccountTokenCondition | undefined {
  const requestIp: NonNullable<AccountTokenCondition["requestIp"]> = {};
  for (const list of ["in", "notIn"] as const) {
    const ranges = condition?.requestIp?.[list];
    if (ranges?.length) requestIp[list] = [...ranges].sort();
  }
  return Object.keys(requestIp).length > 0 ? { requestIp } : undefined;
}

function toSeconds(time: string): string {
  return `${new Date(time).toISOString().slice(0, 19)}Z`;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
