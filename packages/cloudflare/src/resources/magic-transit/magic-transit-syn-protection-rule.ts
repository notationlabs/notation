// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  CreateSynProtectionRuleInput,
  UpdateSynProtectionRuleInput,
  GetSynProtectionRuleOutput,
} from "@notation/blueprints-cloudflare/magic-transit";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { magicTransit } from "src/api/magic-transit";
import { refuseUnset } from "src/resources/refuse-unset";

export type MagicTransitSynProtectionRuleKey = {
  AccountId: string;
  SynProtectionRuleId: string;
};

export type MagicTransitSynProtectionRuleCreateParams = {
  AccountId: string;
  BurstSensitivity: string;
  MitigationType?: string;
  Mode: string;
  RuleName: string;
  RateSensitivity: string;
  Scope: string;
};

export type MagicTransitSynProtectionRuleUpdateParams = {
  BurstSensitivity: string;
  MitigationType?: string;
  Mode: string;
  RateSensitivity: string;
};

export type MagicTransitSynProtectionRuleReadResult = {};

export type MagicTransitSynProtectionRuleSchema = {
  Key: MagicTransitSynProtectionRuleKey;
  CreateParams: MagicTransitSynProtectionRuleCreateParams;
  UpdateParams: MagicTransitSynProtectionRuleUpdateParams;
  ReadResult: MagicTransitSynProtectionRuleReadResult;
};

const magicTransitSynProtectionRule =
  resource<MagicTransitSynProtectionRuleSchema>({
    type: "cloudflare/magic-transit/MagicTransitSynProtectionRule",
    provider: "@notation/cloudflare/resources",
    deletes: false,
    untested: true,
  });

const magicTransitSynProtectionRuleItems = {
  /**
   * The ID of the account.
   *
   * Constraint: at most 32 characters
   */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A protection rule can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** The unique ID of the SYN Protection rule. */
  SynProtectionRuleId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The burst sensitivity. */
  BurstSensitivity: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The type of mitigation. */
  MitigationType: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The mode for SYN Protection. */
  Mode: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The name of the SYN Protection rule. */
  RuleName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The rate sensitivity. */
  RateSensitivity: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The scope for the SYN Protection rule. */
  Scope: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const;

const createRequest = (
  params: MagicTransitSynProtectionRuleCreateParams,
): CreateSynProtectionRuleInput => ({
  account_id: params.AccountId,
  burst_sensitivity: params.BurstSensitivity,
  mitigation_type: params.MitigationType,
  mode: params.Mode,
  name: params.RuleName,
  rate_sensitivity: params.RateSensitivity,
  scope: params.Scope,
});

const updateRequest = (
  key: MagicTransitSynProtectionRuleKey,
  params: MagicTransitSynProtectionRuleUpdateParams,
): UpdateSynProtectionRuleInput => ({
  account_id: key.AccountId,
  rule_id: key.SynProtectionRuleId,
  burst_sensitivity: params.BurstSensitivity,
  mitigation_type: params.MitigationType,
  mode: params.Mode,
  rate_sensitivity: params.RateSensitivity,
});

const keyRequest = (key: MagicTransitSynProtectionRuleKey) => ({
  account_id: key.AccountId,
  rule_id: key.SynProtectionRuleId,
});

const readParams = (output: NonNullable<GetSynProtectionRuleOutput>) => ({
  BurstSensitivity: output.burst_sensitivity,
  MitigationType: output.mitigation_type,
  Mode: output.mode,
  RateSensitivity: output.rate_sensitivity,
});

/**
 * Untested. Replacement is disabled. Sets the mode and sensitivity of SYN flood
 * protection for a traffic scope.
 *
 * Follows the blueprint `cloudflare/magic-transit/syn-protection-rule` at version 1.0.0.
 */
export const MagicTransitSynProtectionRule = magicTransitSynProtectionRule
  .defineSchema(magicTransitSynProtectionRuleItems)
  .defineOperations({
    create: async (params) => {
      try {
        const output = await magicTransit.createSynProtectionRule(
          createRequest(params),
        );
        if (output == null || output.id == null || output.id === "") {
          throw new Error(
            "Create did not return SynProtectionRuleId. Check the provider before retrying.",
          );
        }
        return { SynProtectionRuleId: output.id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      let output: GetSynProtectionRuleOutput | undefined;
      try {
        output = await magicTransit.getSynProtectionRule(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.getSynProtectionRule) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError(
          "MagicTransitSynProtectionRule was not found",
        );
      }
      return { ...key, ...readParams(output) };
    },

    update: async (key, _patch, params) => {
      try {
        await magicTransit.updateSynProtectionRule(updateRequest(key, params));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await magicTransit.deleteSynProtectionRule(keyRequest(key));
      } catch (error) {
        const known =
          matchError(error, magicTransit.deleteSynProtectionRule) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),

    rejectChange: (previous, desired) =>
      refuseUnset(previous, desired, ["MitigationType"]),
  });

export type MagicTransitSynProtectionRuleInstance = InstanceType<
  typeof MagicTransitSynProtectionRule
>;
