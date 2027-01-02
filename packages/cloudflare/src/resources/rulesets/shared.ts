import * as v from "valibot";
import {
  isUnknownAfterApply,
  ResourceNotFoundError,
  type RejectChange,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { CreateZoneRulesetInput } from "@notation/blueprints-cloudflare/rulesets";
import {
  values,
  type RulesetKind,
  type RulesetPhase,
} from "@notation/blueprints-cloudflare/rulesets/ruleset";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { inChangeQueue } from "src/resources/change-queue";
import { isPending } from "src/resources/is-pending";
import { refuseReplace } from "src/resources/refuse-replace";
import {
  lostSettings,
  refuseLostSettings,
} from "src/resources/utils/lost-limits";
import { hideSentBack } from "src/resources/utils/sent-back";

// The parts that the rulesets of a zone and of an account share.

type SentRule = NonNullable<CreateZoneRulesetInput["rules"]>[number];
type Members = Record<string, unknown>;

const isMembers = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the action of a rule does. The members depend on the action. */
export type RulesetActionParameters = NonNullable<
  SentRule["action_parameters"]
>;

// State is JSON, which drops a property that is set to `undefined`, so each
// deploy would see a changed config. `exactOptional` refuses such a property.
const optional = v.exactOptional;

const hasUndefined = (value: unknown): boolean =>
  value === undefined ||
  (typeof value === "object" &&
    value !== null &&
    Object.values(value).some(hasUndefined));

const text = v.pipe(
  v.string(),
  v.nonEmpty("Leave it out instead of leaving it empty."),
);
const count = v.pipe(v.number(), v.integer(), v.minValue(0));

const ruleSchema = v.strictObject({
  /**
   * A name for the rule, which is unique in the ruleset. Deploy uses it to tell
   * your rules from those of someone else, so keep it when you change the rule.
   */
  ref: text,
  /** What Cloudflare does with a request that matches, such as `block`. */
  action: v.pipe(
    v.string(),
    v.regex(/^[a-z_]+$/, "action must be in lowercase, such as block."),
  ),
  /** Which requests match, in Cloudflare's Rules language. */
  expression: text,
  action_parameters: optional(
    v.custom<RulesetActionParameters>(
      (value) => isMembers(value) && !hasUndefined(value),
      "action_parameters must be an object without undefined members.",
    ),
  ),
  description: optional(text),
  /** Whether the rule applies. It does by default. */
  enabled: optional(v.boolean()),
  logging: optional(v.strictObject({ enabled: v.boolean() })),
  /** The limit of a rule in the phase `http_ratelimit`. */
  ratelimit: optional(
    v.strictObject({
      characteristics: v.pipe(v.array(text), v.minLength(1)),
      period: count,
      counting_expression: optional(text),
      mitigation_timeout: optional(v.pipe(v.number(), v.integer())),
      requests_per_period: optional(count),
      requests_to_origin: optional(v.boolean()),
      score_per_period: optional(v.pipe(v.number(), v.integer())),
      score_response_header_name: optional(text),
    }),
  ),
  exposed_credential_check: optional(
    v.strictObject({ username_expression: text, password_expression: text }),
  ),
});

export type RulesetRule = v.InferOutput<typeof ruleSchema>;

export type RulesetUpdateParams = {
  Rules: RulesetRule[];
  Description?: string;
};

export type RulesetCreateParams = RulesetUpdateParams & {
  RulesetName: string;
  Kind: Exclude<RulesetKind, "managed">;
  Phase: Exclude<RulesetPhase, "http_request_sbfm">;
};

const isPhase = (phase: RulesetPhase): phase is RulesetCreateParams["Phase"] =>
  // Cloudflare no longer lets this API change Super Bot Fight Mode.
  phase !== "http_request_sbfm";

const fixed = (name: string) => () =>
  `Cloudflare can't change the ${name} of a ruleset, and deploy doesn't replace one, because its rules wouldn't apply until the new one exists. Declare a second ruleset, and then remove this one.`;

/** The schema of the params that don't depend on the scope. */
export const rulesetItems = {
  RulesetId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name of the ruleset. */
  RulesetName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: fixed("name"),
    value: text,
  },
  /** When Cloudflare runs the rules, such as `http_request_firewall_custom`. */
  Phase: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: fixed("phase"),
    value: v.picklist(values.phase.filter(isPhase)),
  },
  /**
   * All rules of the ruleset, in the order in which Cloudflare runs them.
   *
   * Cloudflare stores an expression in a form of its own. Write it in that
   * form, or each deploy updates the rules.
   */
  Rules: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(ruleSchema),
      v.minLength(1, "Rules needs at least one rule."),
      v.check(
        (rules) => new Set(rules.map(({ ref }) => ref)).size === rules.length,
        "Each rule of a ruleset needs a ref of its own.",
      ),
    ),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
} as const;

export const kindItem = <const Kinds extends RulesetCreateParams["Kind"][]>(
  ...kinds: Kinds
) =>
  ({
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: fixed("kind"),
    value: v.picklist(kinds),
  }) as const;

/** The members of a ruleset that this module reads. */
type LiveRuleset = {
  id: string;
  description?: string;
  phase: RulesetPhase;
  rules?: LiveRule[];
};
type LiveRule = {
  id?: string;
  ref?: string;
  action?: string;
  action_parameters?: object;
};

type RulesetInput = { description?: string; rules: SentRule[] };

/** The calls for the rulesets of one zone or account. */
export type RulesetCalls = {
  /** Names the zone or the account in errors. */
  scope: string;
  get(id: string): Promise<LiveRuleset>;
  getEntrypoint(phase: RulesetPhase): Promise<LiveRuleset>;
  create(
    input: RulesetInput & {
      name: string;
      kind: RulesetCreateParams["Kind"];
      phase: RulesetPhase;
    },
  ): Promise<{ id: string } | null>;
  update(id: string, input: RulesetInput): Promise<unknown>;
  delete(id: string): Promise<unknown>;
};

const REQUEST_HEADERS = "http_request_late_transform";

// Stand in for what deploy must not save, because it can contain a secret. They
// differ from every config, so plan still shows the change.
const HIDDEN_VALUE = "(hidden by Notation)";
const NOT_IN_CODE = "(a rule that isn't in your code)";

/**
 * Refuses a fixed value for a header of the request to the origin, which is
 * often a secret that the origin checks.
 */
function checkHeaders(phase: string, rules: readonly RulesetRule[]): void {
  if (phase !== REQUEST_HEADERS) return;
  for (const { ref, action_parameters } of rules) {
    const headers = action_parameters?.headers;
    if (!isMembers(headers)) continue;
    const name = Object.keys(headers).find((name) => {
      const header = headers[name];
      return isMembers(header) && Object.hasOwn(header, "value");
    });
    if (name) {
      throw new Error(
        `The rule ${ref} has a value for the request header ${name}. Notation would save it in the state, and it can be a secret. If it isn't one, write it as an expression instead, such as expression: '"cloudflare"'. Otherwise, set the rule outside Notation.`,
      );
    }
  }
}

/** Runs `checkHeaders` at plan, if every param is known. */
export function checkConfig(config: Partial<RulesetCreateParams>): void {
  if (isPending(config, "Phase") || isPending(config, "Rules")) return;
  if (config.Phase && Array.isArray(config.Rules)) {
    checkHeaders(config.Phase, config.Rules);
  }
}

/** The members of a rule that only Cloudflare sets. */
const outputs = ["id", "version", "last_updated", "categories"];

/**
 * The members that a read leaves out if the config doesn't have them, because
 * Cloudflare can add them. An update sends them back.
 */
const isKept = (name: string) =>
  ["description", "logging"].includes(name) ||
  (!Object.hasOwn(ruleSchema.entries, name) && !outputs.includes(name));

const refOf = (rule: LiveRule) => rule.ref ?? rule.id ?? "";

/**
 * The version of the ruleset that an `execute` rule runs. Cloudflare returns it,
 * and the blueprint has no such member.
 */
const executedVersion = (rule: LiveRule): unknown =>
  rule.action === "execute"
    ? (rule.action_parameters as Members | undefined)?.version
    : undefined;

/** Returns the live value without the empty members that the config lacks. */
function withoutEmpty(live: unknown, desired: unknown): unknown {
  if (Array.isArray(live)) {
    if (live.length === 0 && desired === undefined) return undefined;
    return live.map((entry, index) =>
      withoutEmpty(
        entry,
        (Array.isArray(desired) ? desired[index] : undefined) ?? entry,
      ),
    );
  }
  if (isMembers(live)) {
    const wanted = isMembers(desired) ? desired : {};
    const members = Object.entries(live)
      .map(([name, value]) => [name, withoutEmpty(value, wanted[name])])
      .filter(([, value]) => value !== undefined);
    if (members.length === 0 && desired === undefined) return undefined;
    return Object.fromEntries(members);
  }
  const isEmpty = live === null || live === "";
  return isEmpty && desired === undefined ? undefined : live;
}

function hideHeaders(rule: Members): Members {
  const parameters = rule.action_parameters;
  if (!isMembers(parameters) || !isMembers(parameters.headers)) return rule;
  const headers = Object.fromEntries(
    Object.entries(parameters.headers).map(([name, header]) => [
      name,
      isMembers(header) && Object.hasOwn(header, "value")
        ? { ...header, value: HIDDEN_VALUE }
        : header,
    ]),
  );
  return { ...rule, action_parameters: { ...parameters, headers } };
}

/** Returns a live rule in the form of the rule with the same `ref` in config. */
function readRule(
  live: LiveRule,
  phase: RulesetPhase,
  desired: RulesetRule | undefined,
): RulesetRule {
  const wanted: Members = desired ?? {};
  const members: Members = Object.fromEntries(
    Object.entries<unknown>({ ...live }).filter(
      ([name, value]) =>
        !outputs.includes(name) &&
        (Object.hasOwn(wanted, name) ||
          !(isKept(name) || (name === "enabled" && value === true))),
    ),
  );
  if (
    executedVersion(live) !== undefined &&
    !Object.hasOwn(desired?.action_parameters ?? {}, "version")
  ) {
    const { version: _version, ...parameters } =
      members.action_parameters as Members;
    members.action_parameters = parameters;
  }
  const rule = withoutEmpty(members, wanted) as Members;
  return {
    ...(phase === REQUEST_HEADERS ? hideHeaders(rule) : rule),
    ref: refOf(live),
  } as RulesetRule;
}

const rulesOf = (params: unknown): RulesetRule[] => {
  const rules = (params as Partial<RulesetUpdateParams> | undefined)?.Rules;
  return Array.isArray(rules)
    ? rules.filter((rule) => !isUnknownAfterApply(rule))
    : [];
};

const findRule = (rules: readonly RulesetRule[], ref: string) =>
  rules.find((rule) => rule.ref === ref);

function readRules(live: LiveRuleset, params: unknown): RulesetRule[] {
  const wanted = rulesOf(params);
  return (live.rules ?? []).map((rule) => {
    const ref = refOf(rule);
    const desired = findRule(wanted, ref);
    // The expression of someone else's rule can contain a secret too.
    return desired || !params
      ? readRule(rule, live.phase, desired)
      : { ref, action: rule.action ?? "unknown", expression: NOT_IN_CODE };
  });
}

/** The rules of the last deploy. A read can have added rules of others. */
const deployedRules = (state: unknown) =>
  rulesOf(state).filter(({ expression }) => expression !== NOT_IN_CODE);

/**
 * Returns the value with a text in place of each `false`. `lostSettings` takes
 * `false` for a missing setting, but in a rule it has a meaning. For example,
 * `cache: false` keeps an answer out of the cache.
 */
function withFalseAsText(value: unknown): unknown {
  if (value === false) return "false";
  if (Array.isArray(value)) return value.map(withFalseAsText);
  if (!isMembers(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => [
      name,
      withFalseAsText(member),
    ]),
  );
}

const isMissing = (error: unknown) => errorMetadata(error)?.status === 404;

async function orMissing<T>(call: Promise<T>): Promise<T | undefined> {
  try {
    return await call;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw mapToStandardError(error);
  }
}

const names = (rules: readonly LiveRule[]) => rules.map(refOf).join(", ");

const notFound = () => new ResourceNotFoundError("The ruleset was not found");

/**
 * Returns the members of a live rule that an update sends back, because neither
 * the config nor the last deploy has them.
 */
function keptMembers(
  live: LiveRule,
  rule: RulesetRule,
  last: RulesetRule | undefined,
): Members {
  const isNew = (name: string) =>
    !Object.hasOwn(rule, name) && !Object.hasOwn(last ?? {}, name);
  return Object.fromEntries(
    Object.entries(live).filter(
      ([name, value]) =>
        value != null &&
        isKept(name) &&
        isNew(name) &&
        // The meaning of the others depends on the action.
        (name === "description" || live.action === rule.action),
    ),
  );
}

/** Returns the rule to send in place of `live`, which has the same `ref`. */
function changedRule(
  live: LiveRule,
  rule: RulesetRule,
  kept: Members,
): SentRule {
  const sent: SentRule = { ...kept, ...rule, id: live.id };
  const version = executedVersion(live);
  const before = live.action_parameters as Members | undefined;
  const after = rule.action_parameters;
  if (
    version !== undefined &&
    rule.action === "execute" &&
    after?.id === before?.id &&
    !Object.hasOwn(after ?? {}, "version")
  ) {
    const parameters: Members = { ...after, version };
    sent.action_parameters = parameters;
  }
  return sent;
}

export const rejectRulesetChange: RejectChange<any> = refuseReplace(
  "Replacing a ruleset deletes it first, and its rules don't apply until the new one exists.",
);

/** The operations of a ruleset. `callsOf` returns the calls for its scope. */
export const rulesetOperations = <Key extends { RulesetId: string }>(
  callsOf: (key: Omit<Key, "RulesetId">) => RulesetCalls,
) => ({
  create: async (params: Omit<Key, "RulesetId"> & RulesetCreateParams) => {
    checkHeaders(params.Phase, params.Rules);
    const calls = callsOf(params);
    const input = { description: params.Description, rules: params.Rules };

    const create = async () => {
      try {
        const output = await calls.create({
          ...input,
          name: params.RulesetName,
          kind: params.Kind,
          phase: params.Phase,
        });
        if (!output?.id) {
          throw new Error(
            `Create did not return RulesetId. Check the rulesets of the ${calls.scope} before retrying.`,
          );
        }
        return { RulesetId: output.id };
      } catch (error) {
        const known = matchError(error);
        // Deploy would take over the ruleset after a ResourceAlreadyExistsError.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    };
    if (params.Kind === "custom") return create();

    // A phase has one entry point. Two resources can name the same one.
    return inChangeQueue(`${calls.scope} ${params.Phase}`, async () => {
      const live = await orMissing(calls.getEntrypoint(params.Phase));
      if (!live) return create();
      if (live.rules?.length) {
        throw new Error(
          `The ${calls.scope} has a ruleset (${live.id}) with rules in the phase ${params.Phase} already: ${names(live.rules)}. Deploy doesn't take over rules that it didn't make. Put all rules of the phase in one ruleset in your code, and delete the existing ones in the Cloudflare dashboard. If an earlier deploy that stopped made them, delete them there too. Then deploy again.`,
        );
      }
      // The dashboard leaves an empty one behind.
      try {
        await calls.update(live.id, {
          ...input,
          description: params.Description ?? live.description,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
      return { RulesetId: live.id };
    });
  },

  read: async (
    key: Key,
    _context?: unknown,
    params?: Partial<RulesetUpdateParams>,
  ) => {
    const live = await orMissing(callsOf(key).get(key.RulesetId));
    if (!live) throw notFound();
    return {
      ...key,
      Rules: readRules(live, params),
      Description: live.description || undefined,
    };
  },

  // The PUT replaces the whole list of rules.
  update: async (
    key: Key,
    patch: object,
    params: RulesetUpdateParams,
    state: object,
  ) => {
    const calls = callsOf(key);
    const live = await orMissing(calls.get(key.RulesetId));
    if (!live) throw notFound();
    checkHeaders(live.phase, params.Rules);

    const rules = live.rules ?? [];
    const deployed = deployedRules(state);
    // Compares each rule by its members, and a rule that isn't in the code as a
    // whole.
    const byRef = (from: readonly RulesetRule[]) =>
      Object.fromEntries(
        rules.map(refOf).map((ref) => {
          const found = findRule(from, ref);
          const isInCode = Boolean(findRule(params.Rules, ref));
          return [
            ref,
            isInCode ? withFalseAsText(found) : found && "a whole rule",
          ];
        }),
      );
    refuseLostSettings(
      `The ruleset ${key.RulesetId} of the ${calls.scope}`,
      lostSettings<{ Rules: object }>(
        { Rules: byRef(readRules(live, params)) },
        {
          patch,
          params: { Rules: byRef(params.Rules) },
          state: { ...state, Rules: byRef(deployed) },
        },
        { names: ["Rules"] },
      ),
    );

    const kept: Members[] = [];
    const sent = params.Rules.map((rule): SentRule => {
      const before = rules.find((other) => refOf(other) === rule.ref);
      if (!before) return rule;
      const members = keptMembers(before, rule, findRule(deployed, rule.ref));
      kept.push(members);
      return changedRule(before, rule, members);
    });
    try {
      await calls.update(key.RulesetId, {
        description:
          params.Description ??
          ("Description" in patch ? "" : live.description),
        rules: sent,
      });
    } catch (error) {
      throw hideSentBack(mapToStandardError(error), kept);
    }
  },

  delete: async (key: Key, state: object) => {
    const calls = callsOf(key);
    const live = await orMissing(calls.get(key.RulesetId));
    if (!live) return;
    const deployed = deployedRules(state);
    const others = (live.rules ?? []).filter(
      (rule) => !findRule(deployed, refOf(rule)),
    );
    if (others.length) {
      throw new Error(
        `The ruleset ${key.RulesetId} of the ${calls.scope} has rules that the last deploy didn't make: ${names(others)}. A delete would remove them too. Delete them in the Cloudflare dashboard first, and then deploy again.`,
      );
    }
    await orMissing(calls.delete(key.RulesetId));
  },
});
