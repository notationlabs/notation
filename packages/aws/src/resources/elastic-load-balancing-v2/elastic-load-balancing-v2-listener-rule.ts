// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { recordSecretValue } from "@notation/utils";
import type {
  CreateRuleInput,
  DescribeRulesOutput,
} from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { optionalPackage } from "src/resources/utils/optional-package";
import { findEntry } from "src/resources/utils/find-entry";
import { mapToStandardError } from "src/resources/utils/errors";
import { tagList } from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { tagsValue } from "src/resources/tags";
import {
  actionsToSend,
  actionsValue,
  checkOidc,
  compact,
  observedActions,
  observedOidcSecret,
  order,
  type Actions,
} from "./actions";
import { elasticLoadBalancingV2Client } from "./client";
import { ElasticLoadBalancingV2Listener } from "./elastic-load-balancing-v2-listener";
import { ElasticLoadBalancingV2TargetGroup } from "./elastic-load-balancing-v2-target-group";
import {
  canWait,
  change,
  createError,
  isSet,
  onlyArn,
  readOrMissing,
  readTags,
  refusePlainSecret,
  remove,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () =>
      import("@notation/blueprints-aws-elastic-load-balancing-v2/listener-rule"),
  )
).values;

const NAME = "ElasticLoadBalancingV2ListenerRule";

const strings = v.optional(v.array(v.string()));
const match = v.optional(v.object({ Values: strings, RegexValues: strings }));

const conditionValue = v.object({
  /** The type, such as `host-header`, `path-pattern` or `source-ip`. */
  Field: v.picklist([
    "host-header",
    "path-pattern",
    "http-header",
    "query-string",
    "http-request-method",
    "source-ip",
  ]),
  HostHeaderConfig: match,
  PathPatternConfig: match,
  /** For a header that holds a secret, use `SecretHeaders` of the rule. */
  HttpHeaderConfig: v.optional(
    v.object({
      HttpHeaderName: v.string(),
      Values: strings,
      RegexValues: strings,
    }),
  ),
  QueryStringConfig: v.optional(
    v.object({
      Values: v.optional(
        v.array(v.object({ Key: v.optional(v.string()), Value: v.string() })),
      ),
    }),
  ),
  HttpRequestMethodConfig: v.optional(v.object({ Values: strings })),
  SourceIpConfig: v.optional(
    v.object({
      /** The addresses, in CIDR notation. */
      Values: strings,
      /** For a dual-stack Network Load Balancer. */
      IpAddressType: v.optional(
        v.picklist(values["Conditions[].SourceIpConfig.IpAddressType"]),
      ),
    }),
  ),
});

const rewrites = v.optional(
  v.object({
    Rewrites: v.array(v.object({ Regex: v.string(), Replace: v.string() })),
  }),
);

const transformValue = v.object({
  Type: v.picklist(values["Transforms[].Type"]),
  HostHeaderRewriteConfig: rewrites,
  UrlRewriteConfig: rewrites,
});

export type ElasticLoadBalancingV2RuleCondition = v.InferOutput<
  typeof conditionValue
>;
export type ElasticLoadBalancingV2RuleTransform = v.InferOutput<
  typeof transformValue
>;

export type ElasticLoadBalancingV2ListenerRuleKey = { RuleArn: string };

export type ElasticLoadBalancingV2ListenerRuleUpdateParams = {
  /** What a request must match. It must match every condition. */
  Conditions: ElasticLoadBalancingV2RuleCondition[];
  /**
   * The headers that a request must have with a secret value, by name. Pass
   * credentials, such as the `credentials.value` of a secret. Plain text is
   * refused.
   */
  SecretHeaders?: Record<string, string>;
  /** AWS checks the rule with the lowest number first. */
  Priority: number;
  Actions: Actions;
  /**
   * The client secret of an `authenticate-oidc` action. Pass a credential, such
   * as the `credentials.value` of a secret. Plain text is refused.
   */
  OidcClientSecret?: string;
  Transforms?: ElasticLoadBalancingV2RuleTransform[];
  Tags?: Record<string, string>;
};

export type ElasticLoadBalancingV2ListenerRuleCreateParams =
  ElasticLoadBalancingV2ListenerRuleUpdateParams & { ListenerArn: string };

export type ElasticLoadBalancingV2ListenerRuleSchema = {
  Key: ElasticLoadBalancingV2ListenerRuleKey;
  CreateParams: ElasticLoadBalancingV2ListenerRuleCreateParams;
  UpdateParams: ElasticLoadBalancingV2ListenerRuleUpdateParams;
  ReadResult: {};
};

const elasticLoadBalancingV2ListenerRule =
  resource<ElasticLoadBalancingV2ListenerRuleSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2ListenerRule",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "the routing of the requests that the rule matches",
    untested: true,
    readLagsCreate: true,
    blocksDeleteOf: [
      ElasticLoadBalancingV2Listener.type,
      ElasticLoadBalancingV2TargetGroup.type,
    ],
  });

const elasticLoadBalancingV2ListenerRuleSchema =
  elasticLoadBalancingV2ListenerRule.defineSchema({
    RuleArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    ListenerArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    Conditions: {
      propertyType: "param",
      presence: "required",
      value: v.array(conditionValue),
    },
    SecretHeaders: {
      propertyType: "param",
      presence: "optional",
      sensitive: { path: ["*"] },
      value: v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^[!#$%&'*+\-.^_`|~0-9a-z]{1,40}$/i,
            "Expected the name of an HTTP header of up to 40 characters",
          ),
        ),
        v.string(),
      ),
    },
    /** Each rule of a listener has its own, from 1 to 50000. */
    Priority: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50_000)),
    },
    Actions: {
      propertyType: "param",
      presence: "required",
      value: actionsValue,
    },
    /** The client secret of an `authenticate-oidc` action, as a credential. */
    OidcClientSecret: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      value: v.string(),
    },
    /** Rewrites the host or the URL before the target gets the request. */
    Transforms: {
      propertyType: "param",
      presence: "optional",
      default: [],
      value: v.array(transformValue),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
  } as const);

/**
 * Untested. Replacement is disabled. A rule of a listener, which sends the
 * requests that match its conditions somewhere else than the default actions.
 * Create fails when the priority is taken, and deploy doesn't take over the rule
 * that has it.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/listener-rule` at version 1.0.0.
 */
export const ElasticLoadBalancingV2ListenerRule =
  elasticLoadBalancingV2ListenerRuleSchema.defineOperations({
    create: async (params, context) => {
      let output;
      try {
        output = await elasticLoadBalancingV2Client().createRule({
          ListenerArn: params.ListenerArn,
          Priority: params.Priority,
          Conditions: [
            ...params.Conditions,
            ...secretConditions(params.SecretHeaders),
          ],
          Actions: actionsToSend(params.Actions, params.OidcClientSecret),
          Transforms: params.Transforms?.length ? params.Transforms : undefined,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw (
          priorityError(error, params.Priority, context) ??
          createError(error, context)
        );
      }
      return {
        RuleArn: onlyArn(
          "rule",
          output.Rules?.map((rule) => rule.RuleArn),
        ),
      };
    },

    read: async (key, _context, params) => {
      const live = await describe(key);
      const { conditions, headers } = observedConditions(
        live.Conditions,
        params,
      );
      return {
        ...key,
        Conditions: conditions,
        ...(params?.SecretHeaders && { SecretHeaders: headers }),
        Priority: Number(live.Priority),
        Actions: observedActions(live.Actions, params?.Actions),
        OidcClientSecret: observedOidcSecret(
          live.Actions,
          params?.OidcClientSecret,
        ),
        Transforms: observedTransforms(live.Transforms, params?.Transforms),
        Tags: await readTags(NAME, key.RuleArn),
      };
    },

    update: async (key, patch, params, _state, context) => {
      const client = elasticLoadBalancingV2Client();
      if ("Priority" in patch) {
        try {
          await client.setRulePriorities({
            RulePriorities: [{ ...key, Priority: params.Priority }],
          });
        } catch (error) {
          throw (
            priorityError(error, params.Priority, context) ??
            mapToStandardError(error)
          );
        }
      }

      const newConditions = "Conditions" in patch || "SecretHeaders" in patch;
      const newActions = "Actions" in patch || "OidcClientSecret" in patch;
      const newTransforms = "Transforms" in patch;
      if (newConditions || newActions || newTransforms) {
        const Conditions = newConditions
          ? [
              ...params.Conditions,
              ...secretConditions(await withLiveSecrets(key, params)),
            ]
          : undefined;
        await change(() =>
          client.modifyRule({
            ...key,
            Conditions,
            Actions: newActions
              ? actionsToSend(params.Actions, params.OidcClientSecret)
              : undefined,
            ...(newTransforms &&
              (params.Transforms?.length
                ? { Transforms: params.Transforms }
                : { ResetTransforms: true })),
          }),
        );
      }
      if ("Tags" in patch) await setTags(NAME, key.RuleArn, params.Tags ?? {});
    },

    delete: (key) =>
      remove(() => elasticLoadBalancingV2Client().deleteRule(key)),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this rule would stop the routing of the requests that it matches. Declare another rule with its own ID and priority, deploy, then remove this one."
        : undefined,

    deriveParams: ({ config }) => {
      const { SecretHeaders } = Object.getOwnPropertyDescriptor(
        config,
        "SecretHeaders",
      )?.get
        ? {}
        : config;
      const secret = Object.keys(SecretHeaders ?? {});
      for (const name of secret) {
        refusePlainSecret(SecretHeaders!, name, `SecretHeaders["${name}"]`);
      }
      checkOidc(config, () => config.Actions);
      const { Conditions = [] } = config;
      checkConditions(Conditions, secret);
      if (Conditions.length === 0 && !isSet(config, "SecretHeaders")) {
        throw new Error(
          "A rule needs at least one condition in Conditions or SecretHeaders.",
        );
      }
      return {};
    },
  });

export type ElasticLoadBalancingV2ListenerRuleInstance = InstanceType<
  typeof ElasticLoadBalancingV2ListenerRule
>;

type Params = ElasticLoadBalancingV2ListenerRuleUpdateParams;
type Live = NonNullable<DescribeRulesOutput["Rules"]>[number];
type LiveCondition = NonNullable<CreateRuleInput["Conditions"]>[number];

const sameName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

const SECRET_NAME =
  /auth|cookie|custom|key|pass|secret|sign|token|verif|credential|^x-origin/i;

/** Refuses a header in Conditions whose name says that it can hold a secret. */
function checkConditions(
  conditions: Params["Conditions"],
  secretHeaders: string[],
): void {
  const seen = new Set<string>();
  for (const name of secretHeaders) {
    if (seen.has(name.toLowerCase())) {
      throw new Error(`SecretHeaders has the header ${name} twice.`);
    }
    seen.add(name.toLowerCase());
  }
  for (const { HttpHeaderConfig } of conditions) {
    const name = HttpHeaderConfig?.HttpHeaderName;
    if (name === undefined) continue;
    if (SECRET_NAME.test(name)) {
      throw new Error(
        `The header ${name} can hold a secret, and Notation would store its value in the state. Move it from Conditions to SecretHeaders, with a credential as its value.`,
      );
    }
    if (seen.has(name.toLowerCase())) {
      throw new Error(
        `The header ${name} is in both Conditions and SecretHeaders. Keep one of them.`,
      );
    }
  }
}

/** Returns the condition for each secret header. */
const secretConditions = (
  headers: Record<string, string> = {},
): LiveCondition[] =>
  Object.entries(headers).map(([HttpHeaderName, value]) => {
    if (/[*?]/.test(value)) {
      throw new Error(
        `The secret of the header ${HttpHeaderName} has a * or a ?, which AWS takes as a wildcard. Choose a secret without them.`,
      );
    }
    return {
      Field: "http-header",
      HttpHeaderConfig: { HttpHeaderName, Values: [value] },
    };
  });

const headerConditions = (
  conditions: readonly LiveCondition[] | undefined,
  name: string,
) =>
  (conditions ?? []).filter((condition) =>
    sameName(condition.HttpHeaderConfig?.HttpHeaderName, name),
  );

/** The one value that a header must have, or undefined if that isn't the rule. */
function onlyValue(
  conditions: readonly LiveCondition[] | undefined,
  name: string,
): string | undefined {
  const [condition, ...others] = headerConditions(conditions, name);
  const { Values = [], RegexValues = [] } = condition?.HttpHeaderConfig ?? {};
  return others.length === 0 && Values.length === 1 && RegexValues.length === 0
    ? Values[0]
    : undefined;
}

/**
 * Fills in the secrets that didn't change, which the update gets as undefined.
 * AWS replaces all conditions at once, so it needs each of them again.
 */
async function withLiveSecrets(
  key: ElasticLoadBalancingV2ListenerRuleKey,
  { SecretHeaders = {} }: Params,
): Promise<Record<string, string>> {
  const entries: [string, string | undefined][] = Object.entries(SecretHeaders);
  if (entries.every(([, value]) => value !== undefined)) return SecretHeaders;
  const { Conditions } = await describe(key);
  return Object.fromEntries(
    entries.map(([name, value]) => {
      if (value !== undefined) return [name, value];
      const live = onlyValue(Conditions, name);
      if (live === undefined) {
        throw new Error(
          `AWS didn't return the current value of the header ${name}, which the update needs. Deploy a new secret for it in the same change.`,
        );
      }
      recordSecretValue(live);
      return [name, live];
    }),
  );
}

/**
 * Splits the live conditions into those of Conditions and those of
 * SecretHeaders. The result has no value of a header or a query that the config
 * doesn't have, because it goes into the state and could be a secret.
 */
function observedConditions(
  live: readonly LiveCondition[] | undefined,
  params: Partial<Params> | undefined,
) {
  const headers: Record<string, string> = {};
  let rest = [...(live ?? [])];
  for (const [name, marker] of Object.entries(params?.SecretHeaders ?? {})) {
    if (onlyValue(live, name) !== undefined) headers[name] = marker;
    const own = headerConditions(live, name);
    rest = rest.filter((condition) => !own.includes(condition));
  }
  const config = params?.Conditions;
  const sorted = (conditions: readonly LiveCondition[]) =>
    conditions.map(canonical).sort();
  const same = config && sameValue(sorted(rest), sorted(config));
  return {
    headers,
    conditions: same ? config : rest.map((entry) => masked(entry, config)),
  };
}

const HIDDEN = "(hidden)";

/** Returns a live condition in the form of the config. */
function masked(
  live: LiveCondition,
  config: Params["Conditions"] | undefined,
): ElasticLoadBalancingV2RuleCondition {
  const text = canonical(live);
  const known = config?.find((condition) => canonical(condition) === text);
  if (known) return known;
  const {
    Values,
    RegexValues,
    HttpHeaderConfig,
    QueryStringConfig,
    ...condition
  } = live;
  const hide = (list: string[] | undefined) => list?.map(() => HIDDEN);
  return compact({
    ...condition,
    HttpHeaderConfig: HttpHeaderConfig && {
      HttpHeaderName: HttpHeaderConfig.HttpHeaderName,
      Values: hide(HttpHeaderConfig.Values),
      RegexValues: hide(HttpHeaderConfig.RegexValues),
    },
    QueryStringConfig: QueryStringConfig && {
      Values: QueryStringConfig.Values?.map(({ Key }) => ({
        Key,
        Value: HIDDEN,
      })),
    },
  }) as ElasticLoadBalancingV2RuleCondition;
}

/**
 * Returns a text that is the same for two conditions that match the same
 * requests. AWS repeats the values of some types in an older form.
 */
function canonical(condition: LiveCondition): string {
  const {
    HostHeaderConfig,
    PathPatternConfig,
    HttpHeaderConfig,
    QueryStringConfig,
    HttpRequestMethodConfig,
    SourceIpConfig,
  } = condition;
  const match: { Values?: unknown[]; RegexValues?: string[] } = {
    ...(HostHeaderConfig ??
      PathPatternConfig ??
      HttpHeaderConfig ??
      QueryStringConfig ??
      HttpRequestMethodConfig ??
      SourceIpConfig),
  };
  const sorted = (list: unknown[] | undefined) =>
    (list ?? [])
      .map((value) =>
        typeof value === "object" && value !== null
          ? JSON.stringify(Object.entries(compact(value)).sort())
          : String(value),
      )
      .sort(order);
  return JSON.stringify([
    condition.Field,
    HttpHeaderConfig?.HttpHeaderName?.toLowerCase(),
    SourceIpConfig?.IpAddressType,
    sorted(match.Values ?? condition.Values),
    sorted(match.RegexValues ?? condition.RegexValues),
  ]);
}

function observedTransforms(
  live: Live["Transforms"],
  config: Params["Transforms"],
): ElasticLoadBalancingV2RuleTransform[] {
  const transforms = (live ?? []) as ElasticLoadBalancingV2RuleTransform[];
  return config && sameValue(compact(transforms), compact(config))
    ? config
    : transforms;
}

/**
 * Returns the error for a priority that another rule has, and undefined for any
 * other error. The same deploy can be moving or deleting that rule, so it waits
 * for about a minute first.
 */
function priorityError(
  error: unknown,
  priority: number,
  context: ResourceOperationContext | undefined,
): Error | undefined {
  if (matchError(error)?.kind !== "already exists") return undefined;
  if (canWait(context)) {
    return waiting(`another rule to leave the priority ${priority}`, context);
  }
  return new Error(
    `Another rule of the listener has the priority ${priority}, and Notation can't confirm that this deployment created it. To swap two rules, move one to a free priority and deploy first. If an interrupted deploy made the rule, delete it and deploy again. Otherwise, choose another priority.`,
    { cause: error },
  );
}

async function describe(
  key: ElasticLoadBalancingV2ListenerRuleKey,
): Promise<Live> {
  const live = await readOrMissing(NAME, () =>
    findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingV2Client().describeRules({
          RuleArns: [key.RuleArn],
          Marker,
        });
        return { entries: page.Rules, next: page.NextMarker };
      },
      (entry) => [entry.RuleArn],
      [key.RuleArn],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}
