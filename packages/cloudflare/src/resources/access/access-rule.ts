import * as v from "valibot";
import type {
  CreatePolicyInput,
  GetPolicyOutput,
} from "@notation/blueprints-cloudflare/access";
import type { PolicyDecision } from "@notation/blueprints-cloudflare/access/policy";
import { storedIpRange } from "./ip-range";

const text = v.pipe(v.string(), v.nonEmpty("It can't be empty."));

/**
 * Text that Cloudflare stores without its outer spaces and line breaks. It
 * also removes U+0085, which JavaScript's `trim` and `\s` leave out, and it
 * keeps U+FEFF, which they include. The schema refuses all of them.
 */
const trimmedText = v.pipe(
  text,
  v.regex(
    /^[^\s\u0085](.*[^\s\u0085])?$/s,
    "It can't start or end with a space or a line break.",
  ),
);

/**
 * An email address. In an `email` rule, Cloudflare also accepts text that isn't
 * an address, and removes the same outer characters as in `trimmedText`.
 */
export const emailSchema = v.pipe(
  v.string(),
  v.regex(/^[^\s\u0085@]+@[^\s\u0085@]+$/, "It must be an email address."),
);

// `exactOptional` refuses a member that is set to `undefined`. The read leaves
// the member out, and deploy counts that as a difference, so each deploy would
// plan an update.
const optionalText = v.exactOptional(text);
const optionalTrimmedText = v.exactOptional(trimmedText);

const riskScoreSchema = v.pipe(
  v.array(v.picklist(["low", "medium", "high", "unscored"])),
  v.minLength(1, "It needs at least one score."),
  // Cloudflare stores a repeated score once.
  v.check(
    (scores) => new Set(scores).size === scores.length,
    "It can't have the same score twice.",
  ),
);

/** The members of each kind of rule, with Cloudflare's own names. */
const ruleKinds = {
  /** Every visitor. */
  everyone: v.strictObject({}),
  /** One email address. */
  email: v.strictObject({ email: emailSchema }),
  /** The email addresses of a domain, such as `example.com`. */
  email_domain: v.strictObject({
    domain: v.pipe(
      v.string(),
      // Cloudflare also accepts `@example.com` and `*.example.com`, and stores
      // them as they are. It removes the same outer characters as in
      // `trimmedText`.
      v.regex(
        /^[^\s\u0085@*.]+(\.[^\s\u0085@*.]+)*$/,
        "It must be a domain, such as example.com, without an @ or a *.",
      ),
    ),
  }),
  /** A Gateway list of email addresses, by its ID. */
  email_list: v.strictObject({ id: trimmedText }),
  /** An Access group, by its ID. */
  group: v.strictObject({ id: text }),
  /** An IP address, or a range in CIDR notation. */
  ip: v.strictObject({
    ip: v.pipe(
      v.string(),
      v.check(
        (ip) => storedIpRange(ip) !== undefined,
        "It must be an IP address or a range, such as 192.0.2.0/24. Write an IPv4 address as IPv4, and not as ::ffff:192.0.2.1.",
      ),
    ),
  }),
  /** A Gateway list of IP addresses, by its ID. */
  ip_list: v.strictObject({ id: trimmedText }),
  /** The country that the request comes from. */
  geo: v.strictObject({
    country_code: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9]{2}$/,
        "It must be the two letters of a country, such as GB.",
      ),
    ),
  }),
  /** Any valid service token of the account. */
  any_valid_service_token: v.strictObject({}),
  /** One Access service token, by its ID. */
  service_token: v.strictObject({ token_id: text }),
  /** The Access service tokens that have a tag. */
  service_token_tag: v.strictObject({ key: text, value: text }),
  /** An OAuth token that another Access application issued. */
  linked_app_token: v.strictObject({ app_uid: text }),
  /** Any valid client certificate. */
  certificate: v.strictObject({}),
  /** The common name of a client certificate. */
  common_name: v.strictObject({ common_name: text }),
  /** A device posture check that passes. */
  device_posture: v.strictObject({
    integration_uid: trimmedText,
    account_id: optionalTrimmedText,
  }),
  /** An identity provider, by its ID. */
  login_method: v.strictObject({ id: trimmedText }),
  /** An authentication method of RFC 8176 that the provider reports. */
  auth_method: v.strictObject({ auth_method: trimmedText }),
  /** An authentication context of Microsoft Entra ID. Only for `Require`. */
  auth_context: v.strictObject({
    id: trimmedText,
    ac_id: trimmedText,
    identity_provider_id: trimmedText,
  }),
  /** A group of Microsoft Entra ID. */
  azureAD: v.strictObject({
    id: trimmedText,
    identity_provider_id: trimmedText,
  }),
  /** A GitHub organization, or a team in it. */
  "github-organization": v.strictObject({
    name: text,
    team: optionalText,
    identity_provider_id: optionalText,
  }),
  /** A group of Google Workspace, by its email address. */
  gsuite: v.strictObject({ email: text, identity_provider_id: text }),
  /** An Okta group. */
  okta: v.strictObject({ name: text, identity_provider_id: text }),
  /** An attribute of a SAML identity. */
  saml: v.strictObject({
    attribute_name: text,
    attribute_value: v.string(),
    identity_provider_id: optionalText,
  }),
  /** A claim of an OIDC identity. */
  oidc: v.strictObject({
    claim_name: text,
    claim_value: v.string(),
    identity_provider_id: optionalText,
  }),
  /** An API that decides for each login. */
  external_evaluation: v.strictObject({
    evaluate_url: trimmedText,
    keys_url: trimmedText,
  }),
  /** The risk score of the user. */
  user_risk_score: v.strictObject({ user_risk_score: riskScoreSchema }),
  /** A member of a Cloudflare account. */
  cloudflare_account_member: v.strictObject({
    account_id: optionalTrimmedText,
  }),
};

type RuleKinds = typeof ruleKinds;
type RuleKind = keyof RuleKinds;

/** A rule: an object with one member, which names the kind of the rule. */
export type AccessRule = {
  [Kind in RuleKind]: { [K in Kind]: v.InferOutput<RuleKinds[Kind]> };
}[RuleKind];

/** Returns why `rule` isn't a rule, or `undefined` when it is one. */
function ruleIssue(rule: unknown): string | undefined {
  const names =
    typeof rule === "object" && rule !== null ? Object.keys(rule) : [];
  // Cloudflare stores a rule with two kinds as two rules, so in `Require`, for
  // example, the read would differ from the config.
  if (names.length !== 1) {
    return `An Access rule must be an object with one member, which names its kind, such as { email: { email: "a@example.com" } }. This one has ${names.length === 0 ? "no members" : names.join(" and ")}.`;
  }
  const kind = names[0]!;
  if (!Object.hasOwn(ruleKinds, kind)) {
    return `${kind} isn't a kind of Access rule. The kinds are ${Object.keys(ruleKinds).join(", ")}.`;
  }
  const result = v.safeParse(
    ruleKinds[kind as RuleKind] as v.GenericSchema,
    (rule as Record<string, unknown>)[kind],
  );
  if (result.success) return undefined;
  const [issue] = result.issues;
  const path = v.getDotPath(issue);
  return `The Access rule ${kind} is invalid${path ? ` at ${path}` : ""}. ${issue.message}`;
}

// A union of the kinds would fail with a message that lists every kind and
// doesn't say what is wrong with the rule.
const ruleSchema = v.pipe(
  v.custom<AccessRule>(() => true),
  v.rawCheck(({ dataset, addIssue }) => {
    const message = ruleIssue(dataset.value);
    if (message) addIssue({ message });
  }),
);

export const rulesSchema = v.array(ruleSchema);

// Rules about a visitor who logs in. A `non_identity` or `bypass` policy
// decides without a login.
const identityKinds: RuleKind[] = [
  "email",
  "email_domain",
  "email_list",
  "login_method",
  "auth_method",
  "auth_context",
  "azureAD",
  "github-organization",
  "okta",
  "saml",
  "oidc",
  "external_evaluation",
  "user_risk_score",
  "cloudflare_account_member",
];

// The kinds that Cloudflare refuses for each decision, in `include`, `exclude`
// and `require` alike. Its message doesn't name the rule. `gsuite` and
// `linked_app_token` aren't here, because they need an identity provider or an
// application to test with, so Cloudflare checks them itself.
const refusedKinds: Record<PolicyDecision, RuleKind[]> = {
  allow: ["service_token_tag"],
  deny: ["service_token_tag"],
  non_identity: identityKinds,
  bypass: [
    ...identityKinds,
    "any_valid_service_token",
    "certificate",
    "service_token_tag",
  ],
};

/**
 * Whether `holder[key]` is or contains an output that plan doesn't know yet,
 * such as the ID of a resource that deploy creates. Plan puts a getter in place
 * of such a value.
 *
 * `deriveParams` must not read it. Plan would then treat every derived param as
 * unknown, `AccountId` too, and show a replace that deploy never makes.
 */
export function isPending(holder: object, key: string): boolean {
  const property = Object.getOwnPropertyDescriptor(holder, key);
  if (!property) return false;
  if (property.get) return true;
  const { value } = property;
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).some((member) => isPending(value, member))
  );
}

/**
 * Returns the kinds of the rules in `config[param]`. Leaves out what isn't a
 * rule, which the schema reports, and a whole rule that plan doesn't know yet.
 */
function kindsOf(config: object, param: string): RuleKind[] {
  const rules = Object.getOwnPropertyDescriptor(config, param)?.value;
  if (!Array.isArray(rules)) return [];
  return Object.values(Object.getOwnPropertyDescriptors(rules))
    .flatMap(({ value }) =>
      typeof value === "object" && value !== null ? Object.keys(value) : [],
    )
    .filter((name): name is RuleKind => Object.hasOwn(ruleKinds, name));
}

/**
 * Returns why a policy with the decision can't have the rules of
 * `config[param]`, or `undefined` when it can.
 */
export function misplacedRule(
  decision: PolicyDecision,
  config: object,
  param: "Include" | "Exclude" | "Require",
): string | undefined {
  for (const kind of kindsOf(config, param)) {
    if (refusedKinds[decision].includes(kind)) {
      return `has the decision ${decision}, which can't have the rule ${kind} in ${param}`;
    }
    if (kind === "auth_context" && param !== "Require") {
      return `has the rule auth_context in ${param}. Only Require can have it`;
    }
  }
  return undefined;
}

/** Returns a valid rule in the form that a read returns. */
export function storedRule(rule: AccessRule): AccessRule {
  if ("ip" in rule) return { ip: { ip: storedIpRange(rule.ip.ip)! } };
  if ("geo" in rule) {
    return { geo: { country_code: rule.geo.country_code.toUpperCase() } };
  }
  if ("email_domain" in rule) {
    return {
      email_domain: { domain: rule.email_domain.domain.toLowerCase() },
    };
  }
  return rule;
}

export type ApiRule = CreatePolicyInput["include"][number];

/**
 * Returns a rule that a read returned, without the members that config can't
 * set. Cloudflare adds an empty `name` to an `azureAD` rule, and an empty `id`
 * to a `github-organization` rule.
 */
export function readRule(rule: GetPolicyOutput["include"][number]): AccessRule {
  const members = Object.entries(rule).map(([kind, value]) => {
    // A kind that notation doesn't know stays as it is. It then fails the
    // schema, and deploy sets the rules back to the config.
    if (!Object.hasOwn(ruleKinds, kind)) return [kind, value];
    const { entries } = ruleKinds[kind as RuleKind];
    return [
      kind,
      Object.fromEntries(
        Object.entries(value).filter(([name]) => Object.hasOwn(entries, name)),
      ),
    ];
  });
  return Object.fromEntries(members) as AccessRule;
}
