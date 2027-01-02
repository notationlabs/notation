import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetPolicyOutput } from "@notation/blueprints-cloudflare/access";
import { access } from "src/api/access";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import type { AccessRule } from "./access-rule";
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

export type { AccessRule };

export type AccessPolicyUpdateParams = PolicyParams;

export type AccessPolicyKey = { AccountId: string; PolicyId: string };

export type AccessPolicyCreateParams = AccessPolicyUpdateParams & {
  AccountId: string;
};

export type AccessPolicySchema = {
  Key: AccessPolicyKey;
  CreateParams: AccessPolicyCreateParams;
  UpdateParams: AccessPolicyUpdateParams;
  ReadResult: {};
};

const accessPolicy = resource<AccessPolicySchema>({
  type: "cloudflare/access/AccessPolicy",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const accessPolicySchema = accessPolicy.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Access policy was created in the account ${previous}. A policy can't move to another account. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  PolicyId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ...policyFields,
} as const);

const keyRequest = (key: AccessPolicyKey) => ({
  account_id: key.AccountId,
  policy_id: key.PolicyId,
});

/**
 * A reusable policy of Cloudflare Access, which decides who gets into the
 * Access applications that use it. A policy that no application uses has no
 * effect.
 *
 * Every change except a change of account updates the policy in place, and
 * reaches each application that uses it. Cloudflare refuses to delete a policy
 * while an application uses it.
 *
 * Deploy sets a policy that was changed outside notation back to the config.
 * It keeps a limit that config never had, and refuses an update that would
 * remove it.
 * It doesn't manage the policy's isolation, its independent MFA and its
 * resolution account, and an update keeps them.
 *
 * Follows the blueprint `cloudflare/access/policy` at version 1.1.0.
 */
export const AccessPolicy = accessPolicySchema.defineOperations({
  // There is no `find`. Names aren't unique, so a policy with the same name
  // could be one that deploy didn't create, and a later destroy would delete
  // it. When the outcome of a create is unknown, the next deploy creates the
  // policy again, and warns that the first one may exist. No application uses
  // that one, so it lets nobody in.
  create: async (params) => {
    try {
      const { id } = await access.createPolicy({
        account_id: params.AccountId,
        ...policyRequest(params),
      });
      return { PolicyId: id };
    } catch (error) {
      const known = matchError(error, access.createPolicy);
      throw (
        invalidRuleError(error, known) ??
        mapToStandardCreateError(error, { known })
      );
    }
  },

  read: async (key, _context, params) => {
    try {
      const policy = await access.getPolicy(keyRequest(key));
      return { ...key, ...readOwnParams(policy, params) };
    } catch (error) {
      const known = matchError(error, access.getPolicy);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Access policy was not found");
  },

  // A PUT removes what the request leaves out. The fields that notation
  // doesn't manage, such as the MFA that the policy asks for, can protect an
  // application, so the update reads them and sends them again.
  update: async (key, patch, params, state) => {
    let current: GetPolicyOutput;
    try {
      current = await access.getPolicy(keyRequest(key));
    } catch (error) {
      throw mapToStandardError(error);
    }
    const change = { patch, params, state };
    if (refuseLostRules(current, change, key)) return;
    try {
      await access.updatePolicy({
        ...keyRequest(key),
        ...policyRequest(params),
        ...unmanagedMembers(current),
      });
    } catch (error) {
      const known = matchError(error, access.updatePolicy);
      throw (
        invalidRuleError(error, known) ?? mapToStandardError(error, { known })
      );
    }
  },

  delete: async (key) => {
    try {
      await access.deletePolicy(keyRequest(key));
    } catch (error) {
      const known = matchError(error, access.deletePolicy);
      if (known?.kind === "not found") return;
      if (known?.code === "12132") {
        throw new ResourceDeletionRefusedError(
          `An Access application still uses the policy ${key.PolicyId} in the Cloudflare account ${key.AccountId}, and Cloudflare deletes only a policy that no application uses. Remove the policy from its applications, then try again.`,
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

export type AccessPolicyInstance = InstanceType<typeof AccessPolicy>;
