// Checking level: untested
import * as v from "valibot";
import type {
  CreateFirewallRuleInput,
  UpdateFirewallRuleInput,
} from "@notation/blueprints-aws-route53resolver";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";
import { Route53ResolverFirewallDomainList } from "./route53-resolver-firewall-domain-list";
import { Route53ResolverFirewallRuleGroup } from "./route53-resolver-firewall-rule-group";
import {
  createOnce,
  deleteAndWait,
  id,
  listRules,
  mayExist,
  nameValue,
  type Context,
  type LiveRule,
} from "./shared";

const NAME = "Route53ResolverFirewallRule";

const values = (
  await optionalPackage(
    "route53resolver",
    () => import("@notation/blueprints-aws-route53resolver/firewall-rule"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1), v.maxLength(128));

const ruleType = v.union([
  /** A threat feed that you subscribe to in AWS Marketplace. */
  v.strictObject({
    PartnerThreatProtection: v.strictObject({ Partner: text }),
  }),
  v.strictObject({
    FirewallAdvancedContentCategory: v.strictObject({ Category: text }),
  }),
  v.strictObject({
    FirewallAdvancedThreatCategory: v.strictObject({ Category: text }),
  }),
  /** Collects the domains that the VPCs look up, so that you can allow them. */
  v.strictObject({
    AutoAllowlist: v.strictObject({
      /** How many hours of earlier queries AWS starts with. */
      InitialDataTimeframeHours: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(168),
      ),
      /** A domain list whose domains AWS copies into the new list. */
      ImportFromFirewallDomainListId: v.optional(id),
    }),
  }),
]);

/** The types that have a name, which AWS might return in place of the number. */
const NAMED_TYPES = [1, 2, 5, 6, 12, 15, 16, 28, 33, 35, 43, 99, 257];

const queryType = v.pipe(
  v.string(),
  v.regex(
    /^([A-Z]{1,16}|TYPE[1-9]\d{0,4})$/,
    "Expected a DNS query type in capitals, such as AAAA or TYPE65",
  ),
  v.check(
    (type) => !NAMED_TYPES.includes(Number(type.replace(/^TYPE/, ""))),
    "Expected the name of this query type, such as AAAA in place of TYPE28",
  ),
);

export type Route53ResolverFirewallRuleKey = {
  FirewallRuleGroupId: string;
  MatchId: string;
  Qtype?: string;
};

export type Route53ResolverFirewallRuleUpdateParams = {
  Priority: number;
  Action: (typeof values)["Action"][number];
  Name: string;
  BlockResponse?: (typeof values)["BlockResponse"][number];
  BlockOverrideDomain?: string;
  BlockOverrideDnsType?: (typeof values)["BlockOverrideDnsType"][number];
  BlockOverrideTtl?: number;
  FirewallDomainRedirectionAction?: (typeof values)["FirewallDomainRedirectionAction"][number];
  ConfidenceThreshold?: (typeof values)["ConfidenceThreshold"][number];
};

export type Route53ResolverFirewallRuleCreateParams = {
  FirewallRuleGroupId: string;
  Qtype?: string;
  FirewallDomainListId?: string;
  DnsThreatProtection?: (typeof values)["DnsThreatProtection"][number];
  FirewallRuleType?: v.InferOutput<typeof ruleType>;
} & Route53ResolverFirewallRuleUpdateParams;

export type Route53ResolverFirewallRuleSchema = {
  Key: Route53ResolverFirewallRuleKey;
  CreateParams: Route53ResolverFirewallRuleCreateParams;
  UpdateParams: Route53ResolverFirewallRuleUpdateParams;
  ReadResult: { AutoAllowlistFirewallDomainListId?: string };
};

type Params = Route53ResolverFirewallRuleCreateParams;

const isAutoAllowlist = (type: Params["FirewallRuleType"]) =>
  type !== undefined && "AutoAllowlist" in type;

/**
 * Untested. Replacement is disabled. A rule of DNS Firewall for the domains of a
 * list, or for what DNS Firewall Advanced detects. Create fails when the group
 * has a rule for the same list and query type, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/route53resolver/firewall-rule` at version 1.0.0.
 */
export const Route53ResolverFirewallRule =
  resource<Route53ResolverFirewallRuleSchema>({
    type: "aws/route53resolver/Route53ResolverFirewallRule",
    provider: "@notation/aws/resources/route53resolver",
    // AWS deletes the domain list that it made for the rule.
    deletes: (params) =>
      isAutoAllowlist(params?.FirewallRuleType)
        ? "the collected and allowed domains"
        : false,
    untested: true,
    blocksDeleteOf: [
      Route53ResolverFirewallRuleGroup.type,
      Route53ResolverFirewallDomainList.type,
    ],
  })
    .defineSchema({
      /** The ID of the group that gets the rule. */
      FirewallRuleGroupId: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        secondaryKey: true,
        value: id,
      },
      /**
       * The type of DNS query that the rule applies to, such as `AAAA` or
       * `TYPE65`. Leave it out for every type.
       */
      Qtype: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        secondaryKey: true,
        default: "",
        value: v.union([v.literal(""), queryType]),
      },
      /**
       * What tells the rule from others: the `FirewallDomainListId`, or the
       * `FirewallThreatProtectionId` that AWS gives to every other rule.
       */
      MatchId: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      /**
       * The list with the domains. Set this, `DnsThreatProtection` or
       * `FirewallRuleType`.
       */
      FirewallDomainListId: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: id,
      },
      /** The threat that DNS Firewall Advanced looks for. */
      DnsThreatProtection: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.picklist(values.DnsThreatProtection),
      },
      /** What else the rule looks for. */
      FirewallRuleType: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: ruleType,
      },
      /** How sure AWS has to be. Needed with `DnsThreatProtection`. */
      ConfidenceThreshold: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.ConfidenceThreshold),
      },
      /**
       * The place of the rule in the group, which has to be unique. The lowest
       * number comes first.
       */
      Priority: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(v.number(), v.integer()),
      },
      Action: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(values.Action),
      },
      Name: {
        propertyType: "param",
        presence: "required",
        value: nameValue,
      },
      /** The answer to a blocked query. Needed with the action `BLOCK`. */
      BlockResponse: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.BlockResponse),
      },
      /** The domain that `OVERRIDE` answers with. */
      BlockOverrideDomain: {
        propertyType: "param",
        presence: "optional",
        value: v.pipe(v.string(), v.regex(/^\S{1,255}$/, "Expected a domain")),
      },
      BlockOverrideDnsType: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.BlockOverrideDnsType),
      },
      /** For how many seconds a resolver can keep the answer. */
      BlockOverrideTtl: {
        propertyType: "param",
        presence: "optional",
        value: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(0),
          v.maxValue(604_800),
        ),
      },
      /** Whether the rule also checks the domains that a CNAME leads to. */
      FirewallDomainRedirectionAction: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.FirewallDomainRedirectionAction),
      },
      /** The list that AWS fills for an `AutoAllowlist` rule. */
      AutoAllowlistFirewallDomainListId: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params, context) => {
        const { FirewallRuleGroupId, FirewallDomainListId, Name } = params;
        if (FirewallDomainListId && !mayExist(context)) {
          const other = await findRule({
            FirewallRuleGroupId,
            MatchId: FirewallDomainListId,
            Qtype: params.Qtype,
          });
          if (other) {
            throw new Error(
              `The rule group ${FirewallRuleGroupId} already has the rule ${other.Name} for the domain list ${FirewallDomainListId} and the same query type, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check the rule in AWS. Delete it and deploy again only if it is yours.`,
            );
          }
        }
        const made = await createOnce(`the firewall rule ${Name}`, context, {
          find: async (token) =>
            (await rulesOf(FirewallRuleGroupId)).find(
              ({ CreatorRequestId }) => CreatorRequestId === token,
            ),
          send: async (CreatorRequestId) =>
            (
              await route53ResolverClient().createFirewallRule({
                CreatorRequestId,
                FirewallRuleGroupId,
                Qtype: params.Qtype || undefined,
                ...sourceOf(params),
                ...settingsOf(params),
              } as CreateFirewallRuleInput)
            ).FirewallRule,
        });
        // AWS gives an ID only to a rule without a domain list of yours.
        const MatchId = FirewallDomainListId ?? made.FirewallThreatProtectionId;
        if (!MatchId) {
          throw new ResourceCreationUnknownError(
            `AWS created the firewall rule ${Name} in ${FirewallRuleGroupId}, but returned no FirewallThreatProtectionId. Delete the rule in AWS before you deploy again.`,
          );
        }
        return { MatchId };
      },

      // What the rule looks for can't change, so a read leaves it out.
      read: async (key, context, params) => {
        const live = await getRule(key);
        checkRule(key, live, params, context);
        const blocks = live.Action === "BLOCK";
        const overrides = blocks && live.BlockResponse === "OVERRIDE";
        return {
          FirewallRuleGroupId: key.FirewallRuleGroupId,
          MatchId: key.MatchId,
          Qtype: key.Qtype ?? "",
          Priority: live.Priority,
          Action: live.Action,
          Name: live.Name,
          ...(blocks && { BlockResponse: live.BlockResponse }),
          ...(overrides && {
            BlockOverrideDomain: sameDomain(
              live.BlockOverrideDomain,
              params?.BlockOverrideDomain,
            ),
            BlockOverrideDnsType: live.BlockOverrideDnsType,
            BlockOverrideTtl: live.BlockOverrideTtl,
          }),
          ...(live.FirewallDomainRedirectionAction && {
            FirewallDomainRedirectionAction:
              live.FirewallDomainRedirectionAction,
          }),
          ...(live.ConfidenceThreshold && {
            ConfidenceThreshold: live.ConfidenceThreshold,
          }),
          AutoAllowlistFirewallDomainListId:
            live.FirewallRuleType?.AutoAllowlist
              ?.AutoAllowlistFirewallDomainListId || undefined,
        };
      },

      update: (key, patch, params, _state, context) =>
        keepContext(context, async () => {
          const live = await getRule(key);
          if (live.Status === "CREATING") {
            if (isAutoAllowlist(params.FirewallRuleType)) {
              throw new Error(
                `AWS can't change ${nameOf(key)} while it is CREATING. Collecting the earlier queries can take days. Deploy again once AWS has finished.`,
              );
            }
            throw waiting(`${nameOf(key)}, which is CREATING`, context);
          }
          // Only a rule with a domain list follows redirections.
          const unset = params.FirewallDomainListId
            ? unsetSettings<Params>(patch, params, live, [
                "FirewallDomainRedirectionAction",
              ])
            : {};
          try {
            await route53ResolverClient().updateFirewallRule({
              ...addressOf(key, live),
              ...unset,
              ...settingsOf(params),
            } satisfies UpdateFirewallRuleInput);
          } catch (error) {
            throw mapToStandardError(explainUnsetSettings(error, unset));
          }
        }),

      delete: (key, _state, context) =>
        deleteAndWait(nameOf(key), context, {
          read: () => getRule(key),
          changing: [],
          remove: (live) =>
            route53ResolverClient().deleteFirewallRule(addressOf(key, live)),
          advice: "Check the rule in AWS, then try again.",
        }),

      rejectChange: (previous, desired, { replace }) =>
        !replace &&
        desired &&
        previous.FirewallDomainRedirectionAction !== undefined &&
        desired.FirewallDomainRedirectionAction === undefined
          ? "AWS doesn't say how an update removes FirewallDomainRedirectionAction. Set the value that you want instead of removing it."
          : undefined,

      deriveParams: ({ config }) => {
        const problem = problemOf(config);
        if (problem) throw new Error(problem);
        return {};
      },
    });

export type Route53ResolverFirewallRuleInstance = InstanceType<
  typeof Route53ResolverFirewallRule
>;

const nameOf = ({ FirewallRuleGroupId, MatchId }: Key) =>
  `the rule for ${MatchId} in the firewall rule group ${FirewallRuleGroupId}`;

type Key = Route53ResolverFirewallRuleKey;

/** Returns the rules of a group, or none if the group doesn't exist. */
const rulesOf = async (group: string) =>
  (await orMissing(listRules(group))) ?? [];

/** Two rules can have the same domain list if their query types differ. */
const findRule = async ({ FirewallRuleGroupId, MatchId, Qtype }: Key) =>
  (await rulesOf(FirewallRuleGroupId)).find(
    (rule) =>
      rule.FirewallThreatProtectionId === MatchId ||
      (rule.FirewallDomainListId === MatchId &&
        (rule.Qtype ?? "") === (Qtype ?? "")),
  );

async function getRule(key: Key): Promise<LiveRule> {
  const live = await findRule(key);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

/** The members that say which rule an update or a delete is for. */
const addressOf = (key: Key, live: LiveRule) => ({
  FirewallRuleGroupId: key.FirewallRuleGroupId,
  ...(live.FirewallThreatProtectionId === key.MatchId
    ? { FirewallThreatProtectionId: key.MatchId }
    : { FirewallDomainListId: key.MatchId }),
  Qtype: key.Qtype || undefined,
});

function checkRule(
  key: Key,
  live: LiveRule,
  params: Partial<Params> | undefined,
  context: Context,
): void {
  if (live.Status === "CREATION_FAILED") {
    throw new Error(
      `AWS couldn't create ${nameOf(key)}: ${live.StatusMessage} Fix the cause. Then remove the rule from your code and deploy, and add it again.`,
    );
  }
  // An AutoAllowlist rule can be in this state for days.
  const collects =
    live.FirewallRuleType?.AutoAllowlist !== undefined ||
    isAutoAllowlist(params?.FirewallRuleType);
  if (live.Status === "CREATING" && !collects) {
    throw waiting(
      `${nameOf(key)}, which is CREATING${live.StatusMessage ? `: ${live.StatusMessage}` : ""}`,
      context,
    );
  }
  if (live.Status === "DELETING") {
    throw waiting(`AWS to delete ${nameOf(key)}`, context);
  }
}

const sourceOf = (params: Params) => ({
  FirewallDomainListId: params.FirewallDomainListId,
  DnsThreatProtection: params.DnsThreatProtection,
  FirewallRuleType: params.FirewallRuleType,
});

/** The settings that config has, which an update always sends together. */
const settingsOf = (params: Params) =>
  Object.fromEntries(
    SETTINGS.flatMap((name) =>
      params[name] === undefined ? [] : [[name, params[name]]],
    ),
  ) as Route53ResolverFirewallRuleUpdateParams;

const OVERRIDES = [
  "BlockOverrideDomain",
  "BlockOverrideDnsType",
  "BlockOverrideTtl",
] as const;

const SETTINGS = [
  "Priority",
  "Action",
  "Name",
  "BlockResponse",
  ...OVERRIDES,
  "FirewallDomainRedirectionAction",
  "ConfidenceThreshold",
] as const;

/** Returns the domain of config if AWS only writes it in another way. */
function sameDomain(live: string | undefined, wanted: string | undefined) {
  const canonical = (domain: unknown) =>
    String(domain).toLowerCase().replace(/\.$/, "");
  return canonical(live) === canonical(wanted) ? wanted : live;
}

/** Why the params don't go together, as far as they are known. */
function problemOf(config: Partial<Params>): string | undefined {
  const sources = [
    "FirewallDomainListId",
    "DnsThreatProtection",
    "FirewallRuleType",
  ].filter((name) => isSet(config, name));
  if (sources.length !== 1) {
    return "A firewall rule needs either FirewallDomainListId, DnsThreatProtection or FirewallRuleType.";
  }
  if (
    isSet(config, "DnsThreatProtection") !==
    isSet(config, "ConfidenceThreshold")
  ) {
    return "Set DnsThreatProtection and ConfidenceThreshold together.";
  }
  const Action = knownValue(config, "Action");
  if (isAutoAllowlist(knownValue(config, "FirewallRuleType"))) {
    if (Action !== undefined && Action !== "ALLOW") {
      return "An AutoAllowlist rule needs the Action ALLOW.";
    }
    const extra = ["Qtype", "FirewallDomainRedirectionAction"].find((name) =>
      isSet(config, name),
    );
    if (extra) return `An AutoAllowlist rule takes no ${extra}.`;
  }
  const needs = (
    condition: boolean,
    names: readonly string[],
    setting: string,
  ) => {
    const wrong = names.find((name) => isSet(config, name) !== condition);
    return (
      wrong &&
      `${wrong} ${condition ? "is needed with" : "is only for"} ${setting}.`
    );
  };
  const response = knownValue(config, "BlockResponse");
  return (
    (Action &&
      needs(Action === "BLOCK", ["BlockResponse"], "the Action BLOCK")) ||
    (response || (Action && Action !== "BLOCK")
      ? needs(response === "OVERRIDE", OVERRIDES, "the BlockResponse OVERRIDE")
      : undefined) ||
    undefined
  );
}
