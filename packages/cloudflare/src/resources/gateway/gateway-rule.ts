// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateRuleInput,
  GetRuleOutput,
} from "@notation/blueprints-cloudflare/gateway";
import {
  values,
  type RuleAction,
  type RuleFilters,
} from "@notation/blueprints-cloudflare/gateway/rule";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { gateway } from "src/api/gateway";
import {
  lostSettings,
  ownSettings,
  refuseLostSettings,
  type Limits,
} from "src/resources/utils/lost-limits";
import { hideSentBack } from "src/resources/utils/sent-back";
import {
  lostUnmanaged,
  readSettings,
  unmanagedSettings,
  withUnmanaged,
} from "src/resources/utils/settings";

// State is JSON, which drops a property that is set to `undefined`, so each
// deploy would see a changed config. `exactOptional` refuses such a property.
const optional = v.exactOptional;

const text = v.pipe(
  v.string(),
  v.nonEmpty("Leave it out instead of leaving it empty."),
);
const port = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65_535));
const flag = optional(v.boolean());

const resolverSchema = v.strictObject({
  ip: text,
  port: optional(port),
  /** Whether Gateway reaches the resolver over a private network. */
  route_through_private_network: flag,
  /** The ID of the virtual network for a private resolver. */
  vnet_id: optional(text),
});

const settingsSchema = v.strictObject({
  /** Lets the child accounts of a managed service provider bypass the rule. */
  allow_child_bypass: flag,
  /** What users can do in an isolated browser. */
  biso_admin_controls: optional(
    v.strictObject({
      /** `v1` uses the members with two letters, and `v2` the named ones. */
      version: optional(
        v.picklist(values["rule_settings.biso_admin_controls.version"]),
      ),
      copy: optional(
        v.picklist(values["rule_settings.biso_admin_controls.copy"]),
      ),
      paste: optional(
        v.picklist(values["rule_settings.biso_admin_controls.paste"]),
      ),
      download: optional(
        v.picklist(values["rule_settings.biso_admin_controls.download"]),
      ),
      upload: optional(
        v.picklist(values["rule_settings.biso_admin_controls.upload"]),
      ),
      keyboard: optional(
        v.picklist(values["rule_settings.biso_admin_controls.keyboard"]),
      ),
      printing: optional(
        v.picklist(values["rule_settings.biso_admin_controls.printing"]),
      ),
      /** Turns off copying and pasting. */
      dcp: flag,
      /** Turns off downloads. */
      dd: flag,
      /** Turns off the keyboard. */
      dk: flag,
      /** Turns off printing. */
      dp: flag,
      /** Turns off uploads. */
      du: flag,
      /** The ID of the watermark to show. */
      wm_id: optional(v.pipe(text, v.maxLength(36))),
    }),
  ),
  /** The page that a blocked user is sent to. */
  block_page: optional(
    v.strictObject({ target_uri: text, include_context: flag }),
  ),
  /** Shows the block page of the account. */
  block_page_enabled: flag,
  /** The reason that the block page shows. */
  block_reason: optional(text),
  /** Lets an account bypass the rules of its parent account. */
  bypass_parent_rule: flag,
  /** How fresh the user's session must be. */
  check_session: optional(
    v.strictObject({ enforce: flag, duration: optional(text) }),
  ),
  /** The names of headers to remove from allowed requests. */
  delete_headers: optional(v.array(text)),
  /** The resolvers of a `resolve` rule. */
  dns_resolvers: optional(
    v.strictObject({
      ipv4: optional(v.array(resolverSchema)),
      ipv6: optional(v.array(resolverSchema)),
    }),
  ),
  /** The addresses that an `egress` rule sends traffic from. */
  egress: optional(
    v.strictObject({
      ipv4: optional(text),
      ipv4_fallback: optional(text),
      ipv6: optional(text),
    }),
  ),
  /** Sends a copy of the request to storage. */
  forensic_copy: optional(v.strictObject({ enabled: flag })),
  /** The Worker that a `forward` rule sends requests to. */
  forward: optional(
    v.strictObject({
      worker_id: v.pipe(
        v.string(),
        v.regex(
          /^[0-9a-f]{32}$/,
          "worker_id must be the public ID of a Worker, with 32 hexadecimal digits.",
        ),
      ),
    }),
  ),
  ignore_cname_category_matches: flag,
  /** Turns off DNSSEC validation, which makes allowed queries less safe. */
  insecure_disable_dnssec_validation: flag,
  ip_categories: flag,
  ip_indicator_feeds: flag,
  /** Where an `l4_override` rule sends traffic. */
  l4override: optional(
    v.strictObject({ ip: optional(text), port: optional(port) }),
  ),
  /** The notification that a device shows when the rule matches. */
  notification_settings: optional(
    v.strictObject({
      enabled: flag,
      msg: optional(text),
      support_url: optional(text),
      include_context: flag,
    }),
  ),
  /** The hostname that an `override` rule answers with. */
  override_host: optional(text),
  /** The addresses that an `override` rule answers with. */
  override_ips: optional(v.array(text)),
  /** Logs the payload of DLP matches. */
  payload_log: optional(v.strictObject({ enabled: flag })),
  /** The files that a `quarantine` rule sandboxes. */
  quarantine: optional(
    v.strictObject({
      file_types: optional(
        v.array(v.picklist(values["rule_settings.quarantine.file_types"])),
      ),
    }),
  ),
  /** Where a `redirect` rule sends the user. */
  redirect: optional(
    v.strictObject({
      target_uri: text,
      include_context: flag,
      preserve_path_and_query: flag,
    }),
  ),
  /** The internal DNS view of a `resolve` rule. */
  resolve_dns_internally: optional(
    v.strictObject({
      view_id: optional(text),
      fallback: optional(
        v.picklist(values["rule_settings.resolve_dns_internally.fallback"]),
      ),
    }),
  ),
  /**
   * Sends the queries of a `resolve` rule to 1.1.1.1. It can't be combined with
   * `dns_resolvers` or `resolve_dns_internally`.
   */
  resolve_dns_through_cloudflare: flag,
  /** What to do when a website has an invalid certificate. */
  untrusted_cert: optional(
    v.strictObject({
      action: optional(
        v.picklist(values["rule_settings.untrusted_cert.action"]),
      ),
    }),
  ),
});

/** Names the settings that `settingsSchema` leaves out on purpose. */
const configSettingsSchema = v.pipe(
  v.any(),
  v.check(
    (settings) =>
      settings?.add_headers === undefined &&
      settings?.set_headers === undefined,
    "Notation doesn't manage add_headers and set_headers, because the value of a header can be a secret. Set them in the Cloudflare dashboard. Deploy keeps them.",
  ),
  settingsSchema,
);

const scheduleSchema = v.strictObject({
  /** The time zone of the times, such as `Europe/London`. */
  time_zone: optional(text),
  /** When the rule is on, such as `08:00-12:30,13:30-17:00`. */
  mon: optional(text),
  tue: optional(text),
  wed: optional(text),
  thu: optional(text),
  fri: optional(text),
  sat: optional(text),
  sun: optional(text),
});

const expirationSchema = v.strictObject({
  /** When the rule stops applying, in UTC, such as `2031-01-31T18:00:00Z`. */
  expires_at: v.pipe(
    v.string(),
    v.regex(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/,
      "expires_at must be a time in UTC, such as 2031-01-31T18:00:00Z.",
    ),
  ),
  /** How many minutes the rule applies after someone resets it, at least 5. */
  duration: optional(v.pipe(v.number(), v.integer(), v.minValue(5))),
});

export type GatewayRuleSettings = v.InferOutput<typeof settingsSchema>;
export type GatewayRuleSchedule = v.InferOutput<typeof scheduleSchema>;
export type GatewayRuleExpiration = v.InferOutput<typeof expirationSchema>;

export type GatewayRuleKey = { AccountId: string; RuleId: string };

export type GatewayRuleUpdateParams = {
  RuleName: string;
  Action: RuleAction;
  Enabled: boolean;
  Filters: RuleFilters[];
  Traffic?: string;
  Identity?: string;
  DevicePosture?: string;
  Description?: string;
  Precedence?: number;
  RuleSettings?: GatewayRuleSettings;
  Schedule?: GatewayRuleSchedule;
  Expiration?: GatewayRuleExpiration;
};

export type GatewayRuleCreateParams = GatewayRuleUpdateParams & {
  AccountId: string;
};

export type GatewayRuleSchema = {
  Key: GatewayRuleKey;
  CreateParams: GatewayRuleCreateParams;
  UpdateParams: GatewayRuleUpdateParams;
  ReadResult: {};
};

const gatewayRule = resource<GatewayRuleSchema>({
  type: "cloudflare/gateway/GatewayRule",
  provider: "@notation/cloudflare/resources",
  deletes: "headers that were set on it outside Notation",
  untested: true,
});

const gatewayRuleSchema = gatewayRule.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A Gateway rule can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  RuleId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name that the dashboard shows. */
  RuleName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.nonEmpty("RuleName can't be empty.")),
  },
  /** What Gateway does with traffic that matches. */
  Action: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.action),
  },
  /**
   * Whether the rule applies. It is required, because Cloudflare turns a rule
   * off without an error if a request leaves it out.
   */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** The kind of traffic that the rule is for. A rule has exactly one. */
  Filters: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(v.picklist(values.filters)),
      v.length(1, "A Gateway rule has exactly one filter."),
    ),
  },
  /**
   * The traffic that matches, such as `any(dns.domains[*] == "example.com")`.
   * Without `Traffic`, `Identity` and `DevicePosture`, all traffic matches.
   *
   * Cloudflare stores each of the three expressions in a form of its own. Write
   * it in that form, or each deploy updates the rule.
   */
  Traffic: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  /** The users that match. */
  Identity: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  /** The state of the devices that match. */
  DevicePosture: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  /** What the rule is for. */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  /**
   * The place of the rule. Gateway evaluates a lower number first. Without it,
   * Cloudflare chooses one, and deploy keeps the one that the rule has.
   */
  Precedence: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.safeInteger()),
  },
  /** The settings of the action. Without `add_headers` and `set_headers`. */
  RuleSettings: {
    propertyType: "param",
    presence: "optional",
    value: configSettingsSchema,
  },
  /** The hours when a DNS rule applies. */
  Schedule: {
    propertyType: "param",
    presence: "optional",
    value: scheduleSchema,
  },
  /** When a DNS rule stops applying. */
  Expiration: {
    propertyType: "param",
    presence: "optional",
    value: expirationSchema,
  },
} as const);

const keyRequest = (key: GatewayRuleKey) => ({
  account_id: key.AccountId,
  rule_id: key.RuleId,
});

const limits: Limits<GatewayRuleUpdateParams> = {
  names: [
    "Traffic",
    "Identity",
    "DevicePosture",
    "RuleSettings",
    "Schedule",
    "Expiration",
  ],
  kindOf: (path, value) => {
    if (!path.startsWith("RuleSettings.")) return "limit";
    const name = path.slice("RuleSettings.".length);
    if (
      [
        "allow_child_bypass",
        "bypass_parent_rule",
        "insecure_disable_dnssec_validation",
      ].includes(name) ||
      (name === "untrusted_cert.action" && value === "pass_through")
    ) {
      return "looser";
    }
    const isLimit =
      typeof value === "object" ||
      ["check_session.", "untrusted_cert."].some((part) =>
        name.startsWith(part),
      ) ||
      /^biso_admin_controls\.(dcp|dd|dk|dp|du|wm_id)$/.test(name) ||
      (name.startsWith("biso_admin_controls.") &&
        String(value).includes("disabled"));
    return isLimit ? "limit" : "unclear";
  },
};

const ruleRequest = (
  params: GatewayRuleUpdateParams,
): Omit<CreateRuleInput, "account_id"> => ({
  name: params.RuleName,
  action: params.Action,
  enabled: params.Enabled,
  filters: params.Filters,
  traffic: params.Traffic,
  identity: params.Identity,
  device_posture: params.DevicePosture,
  description: params.Description,
  precedence: params.Precedence,
  rule_settings: params.RuleSettings,
  schedule: params.Schedule,
  expiration: params.Expiration,
});

/** Returns the time as config has it, if both are the same moment. */
function readExpiration(
  live: GetRuleOutput["expiration"],
  desired: GatewayRuleExpiration | undefined,
): GatewayRuleExpiration | undefined {
  const expiration = readSettings(expirationSchema, live, desired);
  if (!expiration?.expires_at) return undefined;
  const moment = Date.parse(expiration.expires_at);
  if (moment === Date.parse(desired?.expires_at ?? "")) {
    return { ...expiration, expires_at: desired!.expires_at };
  }
  return expiration;
}

const readLimits = (
  rule: GetRuleOutput,
  params?: Partial<GatewayRuleUpdateParams>,
) => ({
  Traffic: rule.traffic || undefined,
  Identity: rule.identity || undefined,
  DevicePosture: rule.device_posture || undefined,
  RuleSettings: readSettings(
    settingsSchema,
    rule.rule_settings,
    params?.RuleSettings,
  ),
  Schedule: readSettings(scheduleSchema, rule.schedule, params?.Schedule),
  Expiration: readExpiration(rule.expiration, params?.Expiration),
});

/** Returns the rule, without the limits that `params` don't have. */
function readRule(
  key: GatewayRuleKey,
  rule: GetRuleOutput,
  params?: GatewayRuleUpdateParams,
) {
  return {
    ...key,
    RuleName: rule.name,
    Action: rule.action,
    Enabled: rule.enabled ?? false,
    Filters: rule.filters,
    ...ownSettings(readLimits(rule, params), params, limits),
    Description: rule.description || undefined,
    // Cloudflare chooses one if config has none.
    Precedence: params?.Precedence === undefined ? undefined : rule.precedence,
  };
}

// The blueprint has no error for a missing rule.
const isMissing = (error: unknown) => errorMetadata(error)?.status === 404;

/**
 * Untested. Replacement is disabled. A policy of Cloudflare Gateway, which
 * filters the DNS queries, connections or web requests of an organization, or
 * decides how they leave Cloudflare.
 *
 * Leaves out the settings `add_headers` and `set_headers`, because the value of
 * a header can be a secret. An update reads them and sends them back. It loses
 * a change that someone else makes to them between the two calls.
 *
 * Follows the blueprint `cloudflare/gateway/rule` at version 1.0.0.
 */
export const GatewayRule = gatewayRuleSchema.defineOperations({
  // There is no `find`. A rule with the same name could be one that deploy
  // didn't create, and a later destroy would delete it.
  create: async (params) => {
    try {
      const output = await gateway.createRule({
        account_id: params.AccountId,
        ...ruleRequest(params),
      });
      if (!output?.id) {
        throw new Error(
          "Create did not return RuleId. Check the Gateway policies of the account before retrying.",
        );
      }
      return { RuleId: output.id };
    } catch (error) {
      const known = matchError(error);
      // Deploy would take over the rule after a ResourceAlreadyExistsError.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, _context, params) => {
    let rule: GetRuleOutput | undefined;
    try {
      rule = await gateway.getRule(keyRequest(key));
    } catch (error) {
      if (!isMissing(error)) throw mapToStandardError(error);
    }
    if (!rule || rule.deleted_at) {
      throw new ResourceNotFoundError("Gateway rule was not found");
    }
    return readRule(key, rule, params);
  },

  // The PUT removes what the request leaves out. So it also sends the settings
  // that only Cloudflare has, and the precedence if config has none.
  update: async (key, patch, params, state) => {
    let kept: Record<string, unknown> = {};
    try {
      const rule = await gateway.getRule(keyRequest(key));
      kept = unmanagedSettings(settingsSchema, rule.rule_settings);
      const settings = withUnmanaged(settingsSchema, params.RuleSettings, kept);
      const schedule = withUnmanaged(
        scheduleSchema,
        params.Schedule,
        unmanagedSettings(scheduleSchema, rule.schedule),
      );
      // Without an expression, for example, an allow rule matches everyone.
      const change = { patch, params, state };
      // The code can have removed a time that it wrote in another form.
      const written = {
        Schedule: params.Schedule ?? state.Schedule,
        Expiration: params.Expiration ?? state.Expiration,
        RuleSettings: params.RuleSettings,
      };
      const names = [
        ...lostSettings(readLimits(rule, written), change, limits),
        ...lostUnmanaged(kept, settings, "RuleSettings"),
      ];
      const readFor = (params: GatewayRuleUpdateParams) =>
        readRule(key, rule, params);
      if (
        refuseLostSettings(
          `The Gateway rule ${rule.name}`,
          names,
          readFor,
          change,
        )
      )
        return;
      await gateway.replaceRule({
        ...keyRequest(key),
        ...ruleRequest(params),
        precedence: params.Precedence ?? rule.precedence,
        rule_settings: Object.keys(settings).length ? settings : undefined,
        schedule: Object.keys(schedule).length ? schedule : undefined,
      });
    } catch (error) {
      throw hideSentBack(mapToStandardError(error), kept);
    }
  },

  delete: async (key) => {
    try {
      await gateway.deleteRule(keyRequest(key));
    } catch (error) {
      if (isMissing(error)) return;
      throw mapToStandardError(error);
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type GatewayRuleInstance = InstanceType<typeof GatewayRule>;
