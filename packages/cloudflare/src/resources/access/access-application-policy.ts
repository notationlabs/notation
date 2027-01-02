// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetApplicationPolicyOutput,
  GetPolicyOutput,
} from "@notation/blueprints-cloudflare/access";
import { access } from "src/api/access";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import {
  invalidRuleError,
  policyFields,
  policyRequest,
  readOwnParams,
  refuseLostRules,
  storedParams,
  unmanagedMembers,
  type PolicyParams,
} from "./access-policy.shared";

export type AccessApplicationPolicyKey = {
  AccountId: string;
  AppId: string;
  PolicyId: string;
};

export type AccessApplicationPolicyUpdateParams = PolicyParams & {
  Precedence: number;
};

export type AccessApplicationPolicyCreateParams =
  AccessApplicationPolicyUpdateParams & { AccountId: string; AppId: string };

export type AccessApplicationPolicySchema = {
  Key: AccessApplicationPolicyKey;
  CreateParams: AccessApplicationPolicyCreateParams;
  UpdateParams: AccessApplicationPolicyUpdateParams;
  ReadResult: {};
};

const accessApplicationPolicy = resource<AccessApplicationPolicySchema>({
  type: "cloudflare/access/AccessApplicationPolicy",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Only a new application forces a replace, so the two policies never have the
  // same place.
  replaceCreatesFirst: true,
});

const accessApplicationPolicySchema = accessApplicationPolicy.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A policy of an Access application can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** The `AppId` of the application that the policy belongs to. */
  AppId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.nonEmpty()),
  },
  PolicyId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The place of the policy among those of the application. Access evaluates
   * the lowest first, but every `non_identity` and `bypass` policy before the
   * `allow` and `deny` ones.
   */
  Precedence: {
    propertyType: "param",
    presence: "required",
    // Cloudflare gives a policy with the precedence 0 the last place.
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  ...policyFields,
} as const);

const keyRequest = (key: AccessApplicationPolicyKey) => ({
  account_id: key.AccountId,
  app_id: key.AppId,
  policy_id: key.PolicyId,
});

// The client types the rules of this call loosely. Cloudflare returns the same
// policy as from the calls for reusable policies.
const asPolicy = (policy: GetApplicationPolicyOutput) =>
  policy as unknown as GetPolicyOutput;

/**
 * A policy that belongs to one Access application, which no other application
 * can use. An infrastructure application takes only such policies. For other
 * applications, prefer an `AccessPolicy`, which several applications can use.
 *
 * Every change except a new application or account updates the policy in place.
 * When Cloudflare moves a policy to another place, it can also change the
 * `Precedence` of the policies in between. The next deploy sets those back.
 *
 * Cloudflare deletes the policy with its application.
 *
 * Follows the blueprint `cloudflare/access/application-policy` at version
 * 1.2.0.
 */
export const AccessApplicationPolicy =
  accessApplicationPolicySchema.defineOperations({
    // There is no `find`, because names aren't unique. After a create with an
    // unknown outcome, the next deploy creates the policy again. Cloudflare
    // refuses that when the first one has the place, so it never makes two.
    create: async (params) => {
      try {
        const { id } = await access.createApplicationPolicy({
          account_id: params.AccountId,
          app_id: params.AppId,
          precedence: params.Precedence,
          ...policyRequest(params),
        });
        return { PolicyId: id };
      } catch (error) {
        const known = matchError(error, access.createApplicationPolicy);
        if (String(error).includes("policy precedences must be unique")) {
          throw new Error(
            `The Access application already has a policy with the Precedence ${params.Precedence}. Deploy doesn't take that policy over. Give this one another Precedence. If this deploy moves the other policy, deploy again. If an earlier deploy stopped while it created this policy, delete the policy in Cloudflare first.`,
            { cause: error },
          );
        }
        throw (
          invalidRuleError(error, known) ??
          mapToStandardCreateError(error, { known })
        );
      }
    },

    read: async (key, _context, params) => {
      try {
        const policy = await access.getApplicationPolicy(keyRequest(key));
        return {
          ...key,
          Precedence: policy.precedence,
          ...readOwnParams(asPolicy(policy), params),
        };
      } catch (error) {
        const known = matchError(error, access.getApplicationPolicy);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError(
        "Access application policy was not found",
      );
    },

    // A PUT removes what the request leaves out, so the update reads the
    // fields that notation doesn't manage and sends them again.
    update: async (key, patch, params, state) => {
      let current: GetApplicationPolicyOutput;
      try {
        current = await access.getApplicationPolicy(keyRequest(key));
      } catch (error) {
        throw mapToStandardError(error);
      }
      const change = { patch, params, state };
      const found = { ...key, Precedence: current.precedence };
      if (refuseLostRules(asPolicy(current), change, found)) return;
      try {
        await access.updateApplicationPolicy({
          ...keyRequest(key),
          precedence: params.Precedence,
          ...policyRequest(params),
          ...unmanagedMembers(asPolicy(current)),
        });
      } catch (error) {
        const known = matchError(error, access.updateApplicationPolicy);
        throw (
          invalidRuleError(error, known) ?? mapToStandardError(error, { known })
        );
      }
    },

    delete: async (key) => {
      try {
        await access.deleteApplicationPolicy(keyRequest(key));
      } catch (error) {
        const known = matchError(error, access.deleteApplicationPolicy);
        if (known?.kind === "not found") return;
        // The blueprint has one reason for this error: the policy was made
        // reusable, so other applications can use it now.
        if (known?.code === "12130") {
          throw new ResourceDeletionRefusedError(
            `The Access policy ${key.PolicyId} was made reusable, so Cloudflare doesn't delete it through its application. Remove it from its applications and delete it in the Cloudflare dashboard, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    // The type of config leaves out each param that is in the return type, so
    // the cast keeps them.
    deriveParams: ({ config }) =>
      ({ AccountId: accountId(), ...storedParams(config) }) as {
        AccountId: string;
      },
  });

export type AccessApplicationPolicyInstance = InstanceType<
  typeof AccessApplicationPolicy
>;
