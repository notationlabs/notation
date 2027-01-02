// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { region } from "src/resources/config";
import { sesCalls } from "./calls";
import { sesClient } from "./client";
import { SESReceiptRuleSet } from "./ses-receipt-rule-set";

const NAME = "SESActiveReceiptRuleSet";

export type SESActiveReceiptRuleSetKey = { Region: string };

export type SESActiveReceiptRuleSetParams = {
  RuleSetName: string;
  Replaces?: string;
};

export type SESActiveReceiptRuleSetSchema = {
  Key: SESActiveReceiptRuleSetKey;
  CreateParams: SESActiveReceiptRuleSetParams;
  UpdateParams: SESActiveReceiptRuleSetParams;
  ReadResult: {};
};

const ruleSetName = v.pipe(
  v.string(),
  v.regex(
    /^[A-Za-z0-9]([A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/,
    "Expected 1 to 64 letters, digits, hyphens and underscores that start and end with a letter or digit",
  ),
);

/**
 * Untested. Replacement is disabled. The receipt rule set with which SES handles
 * incoming email. An account has one in each region. Create fails if another
 * rule set is active, unless `Replaces` names it. Delete turns off receiving,
 * unless someone else has made another rule set active.
 *
 * Follows the blueprint `aws/ses/active-receipt-rule-set` at version 1.0.0.
 */
export const SESActiveReceiptRuleSet = resource<SESActiveReceiptRuleSetSchema>({
  type: "aws/ses/SESActiveReceiptRuleSet",
  provider: "@notation/aws/resources/ses",
  deletes: "receiving of email in the region",
  untested: true,
  requireCreateResult: true,
  // AWS refuses to delete the active rule set.
  blocksDeleteOf: [SESReceiptRuleSet.type],
})
  .defineSchema({
    /** The region of this deployment. */
    Region: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    RuleSetName: {
      propertyType: "param",
      presence: "required",
      value: ruleSetName,
    },
    /**
     * The rule set that is active before the create. It says that this
     * deployment can take its place. Nothing uses it after the create.
     */
    Replaces: {
      propertyType: "param",
      presence: "optional",
      value: ruleSetName,
    },
  } as const)
  .defineOperations({
    // SES has no conditional write. A rule set that someone makes active
    // between the read and the write is replaced.
    create: async ({ RuleSetName, Replaces }) => {
      const active = await activeRuleSet();
      if (active !== undefined && active !== Replaces) {
        throw new Error(
          active === RuleSetName
            ? `The receipt rule set ${active} is already active, and Notation can't confirm that this deployment did that. If it may manage the active rule set of this region, such as after an interrupted deploy, set Replaces to "${active}" and deploy again.`
            : `The receipt rule set ${active} handles the incoming email of this region. Making ${RuleSetName} active would stop its rules. If that is what you want, set Replaces to "${active}" and deploy again.`,
        );
      }
      await sesCalls.create(() =>
        sesClient().setActiveReceiptRuleSet({ RuleSetName }),
      );
      return { Region: region() };
    },

    // Replaces is left out, because SES doesn't know it.
    read: async () => {
      const active = await activeRuleSet();
      if (active === undefined) {
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      return { Region: region(), RuleSetName: active };
    },

    update: async (_key, patch, { RuleSetName }) => {
      if (!("RuleSetName" in patch)) return;
      await sesCalls.change(() =>
        sesClient().setActiveReceiptRuleSet({ RuleSetName }),
      );
    },

    delete: async (_key, { RuleSetName }) => {
      if ((await activeRuleSet()) !== RuleSetName) return;
      // Without a name, this turns off receiving.
      await sesCalls.change(() => sesClient().setActiveReceiptRuleSet({}));
    },
  });

export type SESActiveReceiptRuleSetInstance = InstanceType<
  typeof SESActiveReceiptRuleSet
>;

/** Returns undefined if no rule set is active. */
async function activeRuleSet(): Promise<string | undefined> {
  const { Metadata } = await sesCalls.change(() =>
    sesClient().describeActiveReceiptRuleSet({}),
  );
  return Metadata?.Name || undefined;
}
