// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { rulesets } from "src/api/rulesets";
import {
  checkConfig,
  kindItem,
  rejectRulesetChange,
  rulesetItems,
  rulesetOperations,
  type RulesetCreateParams,
  type RulesetUpdateParams,
} from "./shared";

export type {
  RulesetActionParameters,
  RulesetRule,
  RulesetUpdateParams,
} from "./shared";

export type ZoneRulesetKey = { ZoneId: string; RulesetId: string };

export type ZoneRulesetCreateParams = RulesetCreateParams & {
  ZoneId: string;
  Kind: "zone" | "custom";
};

export type ZoneRulesetSchema = {
  Key: ZoneRulesetKey;
  CreateParams: ZoneRulesetCreateParams;
  UpdateParams: RulesetUpdateParams;
  ReadResult: {};
};

const zoneRuleset = resource<ZoneRulesetSchema>({
  type: "cloudflare/rulesets/ZoneRuleset",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const zoneRulesetSchema = zoneRuleset.defineSchema({
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A ruleset can't move to another zone. Declare a second ruleset, and then remove this one.",
    value: v.pipe(v.string(), v.nonEmpty("ZoneId can't be empty.")),
  },
  ...rulesetItems,
  /**
   * `zone` has the rules that Cloudflare runs in the phase. `custom` is a
   * group of rules that runs only if a rule of a `zone` ruleset executes it.
   */
  Kind: kindItem("zone", "custom"),
} as const);

const operations = rulesetOperations<ZoneRulesetKey>(({ ZoneId: zone_id }) => ({
  scope: `Cloudflare zone ${zone_id}`,
  get: (ruleset_id) => rulesets.getZoneRuleset({ zone_id, ruleset_id }),
  getEntrypoint: (ruleset_phase) =>
    rulesets.getZoneEntrypointRuleset({ zone_id, ruleset_phase }),
  create: (input) => rulesets.createZoneRuleset({ zone_id, ...input }),
  update: (ruleset_id, input) =>
    rulesets.updateZoneRuleset({ zone_id, ruleset_id, ...input }),
  delete: (ruleset_id) => rulesets.deleteZoneRuleset({ zone_id, ruleset_id }),
}));

/**
 * The rules of a zone in one phase, or a custom group of rules. It manages the
 * whole list of rules. Create, update and delete fail if they would remove a
 * rule that someone else made. An update also fails if it would remove a
 * setting that someone else added to a rule. It keeps a description, the
 * logging and members that Notation doesn't know.
 *
 * Follows the blueprint `cloudflare/rulesets/ruleset` at version 1.0.1.
 */
export const ZoneRuleset = zoneRulesetSchema.defineOperations({
  ...operations,
  rejectChange: rejectRulesetChange,
  deriveParams: ({ config }) => {
    checkConfig(config);
    return {};
  },
});

export type ZoneRulesetInstance = InstanceType<typeof ZoneRuleset>;
