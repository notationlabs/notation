// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { accountId } from "src/api/client";
import { rulesets } from "src/api/rulesets";
import {
  checkConfig,
  kindItem,
  rulesetItems,
  rulesetOperations,
  type RulesetCreateParams,
  type RulesetUpdateParams,
} from "./shared";

export type AccountRulesetKey = { AccountId: string; RulesetId: string };

export type AccountRulesetCreateParams = RulesetCreateParams & {
  AccountId: string;
  Kind: "root" | "custom";
};

export type AccountRulesetSchema = {
  Key: AccountRulesetKey;
  CreateParams: AccountRulesetCreateParams;
  UpdateParams: RulesetUpdateParams;
  ReadResult: {};
};

const accountRuleset = resource<AccountRulesetSchema>({
  type: "cloudflare/rulesets/AccountRuleset",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  untested: true,
});

const accountRulesetSchema = accountRuleset.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A ruleset can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  ...rulesetItems,
  /**
   * `root` has the rules that Cloudflare runs in the phase. `custom` is a
   * group of rules that runs only if a rule of a `root` ruleset executes it.
   */
  Kind: kindItem("root", "custom"),
} as const);

const operations = rulesetOperations<AccountRulesetKey>(
  ({ AccountId: account_id }) => ({
    scope: `Cloudflare account ${account_id}`,
    get: (ruleset_id) => rulesets.getAccountRuleset({ account_id, ruleset_id }),
    getEntrypoint: (ruleset_phase) =>
      rulesets.getAccountEntrypointRuleset({ account_id, ruleset_phase }),
    create: (input) => rulesets.createAccountRuleset({ account_id, ...input }),
    update: (ruleset_id, input) =>
      rulesets.updateAccountRuleset({ account_id, ruleset_id, ...input }),
    delete: (ruleset_id) =>
      rulesets.deleteAccountRuleset({ account_id, ruleset_id }),
  }),
);

/**
 * Untested. Replacement is disabled. The rules of an account in one phase, or a
 * custom group of rules. It works as `ZoneRuleset` does, for all zones of the
 * account.
 *
 * Follows the blueprint `cloudflare/rulesets/ruleset` at version 1.0.1.
 */
export const AccountRuleset = accountRulesetSchema.defineOperations({
  ...operations,
  deriveParams: ({ config }) => {
    checkConfig(config);
    return { AccountId: accountId() };
  },
});

export type AccountRulesetInstance = InstanceType<typeof AccountRuleset>;
