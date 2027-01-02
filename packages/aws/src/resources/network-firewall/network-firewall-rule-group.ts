// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateRuleGroupInput,
  DescribeRuleGroupOutput,
  UpdateRuleGroupInput,
} from "@notation/blueprints-aws-network-firewall";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { canonical, inFormOf } from "src/resources/utils/live-form";
import {
  settingsOfOthers,
  withLiveMembers,
} from "src/resources/utils/live-members";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { networkFirewallClient } from "./client";
import {
  changeWithToken,
  deleteAndWait,
  descriptionValue,
  encryptionValue,
  nameTaken,
  networkFirewallTags,
  observedEncryption,
  resourceName,
  writeTags,
  type Encryption,
} from "./shared";

const NAME = "NetworkFirewallRuleGroup";

const values = (
  await optionalPackage(
    "network-firewall",
    () => import("@notation/blueprints-aws-network-firewall/rule-group"),
  )
).values;

const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));
const arn = v.pipe(text(256), v.startsWith("arn:"));
const port = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(65_535));

const ruleVariables = v.strictObject({
  IPSets: v.optional(
    v.record(v.string(), v.strictObject({ Definition: v.array(v.string()) })),
  ),
  PortSets: v.optional(
    v.record(v.string(), v.strictObject({ Definition: v.array(v.string()) })),
  ),
  ContextSets: v.optional(
    v.record(
      v.string(),
      v.strictObject({
        Definition: v.pipe(
          v.array(text(64)),
          v.minLength(1),
          v.maxLength(1_000),
        ),
      }),
    ),
  ),
});
const referenceSets = v.strictObject({
  IPSetReferences: v.optional(
    v.record(v.string(), v.strictObject({ ReferenceArn: arn })),
  ),
});
/** Rules in Suricata's format, with one rule in each line. */
const rulesString = v.pipe(v.string(), v.maxLength(2_000_000));
const ruleOptions = v.array(
  v.strictObject({
    Keyword: text(128),
    Settings: v.optional(v.array(text(8_192))),
  }),
);

/** AWS takes one kind of rules, and the others would be left out. */
const oneKind = <T extends v.GenericSchema<object>>(schema: T) =>
  v.pipe(
    schema,
    v.check(
      (source) =>
        Object.values(source).filter((rules) => rules !== undefined).length ===
        1,
      "Expected exactly one kind of rules",
    ),
  );

const ports = v.array(v.strictObject({ FromPort: port, ToPort: port }));
const addresses = v.array(v.strictObject({ AddressDefinition: text(255) }));
const flags =
  values[
    "RuleGroup.RulesSource.StatelessRulesAndCustomActions.StatelessRules[].RuleDefinition.MatchAttributes.TCPFlags[].Flags"
  ];

const ruleGroupValue = v.strictObject({
  RulesSource: oneKind(
    v.strictObject({
      RulesString: v.optional(rulesString),
      RulesSourceList: v.optional(
        v.strictObject({
          Targets: v.pipe(v.array(v.string()), v.minLength(1)),
          TargetTypes: v.pipe(
            v.array(
              v.picklist(
                values["RuleGroup.RulesSource.RulesSourceList.TargetTypes"],
              ),
            ),
            v.minLength(1),
          ),
          GeneratedRulesType: v.picklist(
            values["RuleGroup.RulesSource.RulesSourceList.GeneratedRulesType"],
          ),
        }),
      ),
      StatefulRules: v.optional(
        v.array(
          v.strictObject({
            Action: v.picklist(
              values["RuleGroup.RulesSource.StatefulRules[].Action"],
            ),
            Header: v.strictObject({
              Protocol: v.picklist(
                values["RuleGroup.RulesSource.StatefulRules[].Header.Protocol"],
              ),
              Source: text(1_024),
              SourcePort: text(1_024),
              Direction: v.picklist(
                values[
                  "RuleGroup.RulesSource.StatefulRules[].Header.Direction"
                ],
              ),
              Destination: text(1_024),
              DestinationPort: text(1_024),
            }),
            RuleOptions: ruleOptions,
          }),
        ),
      ),
      StatelessRulesAndCustomActions: v.optional(
        v.strictObject({
          StatelessRules: v.pipe(
            v.array(
              v.strictObject({
                /** AWS starts with the lowest one. */
                Priority: v.pipe(
                  v.number(),
                  v.integer(),
                  v.minValue(1),
                  v.maxValue(65_535),
                ),
                RuleDefinition: v.strictObject({
                  MatchAttributes: v.strictObject({
                    Sources: v.optional(addresses),
                    Destinations: v.optional(addresses),
                    SourcePorts: v.optional(ports),
                    DestinationPorts: v.optional(ports),
                    Protocols: v.optional(
                      v.array(
                        v.pipe(
                          v.number(),
                          v.integer(),
                          v.minValue(0),
                          v.maxValue(255),
                        ),
                      ),
                    ),
                    TCPFlags: v.optional(
                      v.array(
                        v.strictObject({
                          Flags: v.array(v.picklist(flags)),
                          Masks: v.optional(v.array(v.picklist(flags))),
                        }),
                      ),
                    ),
                  }),
                  Actions: v.pipe(v.array(v.string()), v.minLength(1)),
                }),
              }),
            ),
            v.check(
              (rules) =>
                new Set(rules.map(({ Priority }) => Priority)).size ===
                rules.length,
              "Expected a different Priority for each rule",
            ),
          ),
          CustomActions: v.optional(
            v.pipe(
              v.array(
                v.strictObject({
                  ActionName: v.pipe(
                    v.string(),
                    v.regex(
                      /^[a-zA-Z0-9]{1,128}$/,
                      "Expected 1 to 128 letters and digits",
                    ),
                  ),
                  ActionDefinition: v.strictObject({
                    PublishMetricAction: v.strictObject({
                      Dimensions: v.pipe(
                        v.array(v.strictObject({ Value: text(128) })),
                        v.minLength(1),
                      ),
                    }),
                  }),
                }),
              ),
              v.maxLength(10),
            ),
          ),
        }),
      ),
    }),
  ),
  RuleVariables: v.optional(ruleVariables),
  ReferenceSets: v.optional(referenceSets),
  /** How AWS orders the stateful rules. It can't change. */
  StatefulRuleOptions: v.optional(
    v.strictObject({
      RuleOrder: v.picklist(values["RuleGroup.StatefulRuleOptions.RuleOrder"]),
    }),
  ),
});

const firewallRuleGroupValue = v.strictObject({
  RulesSource: oneKind(
    v.strictObject({
      RulesString: v.optional(rulesString),
      FirewallRules: v.optional(
        v.array(
          v.strictObject({
            Action: v.picklist(
              values["FirewallRuleGroup.RulesSource.FirewallRules[].Action"],
            ),
            ActionScope: v.picklist(
              values[
                "FirewallRuleGroup.RulesSource.FirewallRules[].ActionScope"
              ],
            ),
            Hook: v.picklist(
              values["FirewallRuleGroup.RulesSource.FirewallRules[].Hook"],
            ),
            Protocol: v.picklist(
              values["FirewallRuleGroup.RulesSource.FirewallRules[].Protocol"],
            ),
            SourceIPs: v.optional(text(1_024)),
            DestIPs: v.optional(text(1_024)),
            SourcePorts: v.optional(text(1_024)),
            DestPorts: v.optional(text(1_024)),
            RuleOptions: v.optional(ruleOptions),
            AcceptPriorHooks: v.optional(v.boolean()),
            AlertEnabled: v.optional(v.boolean()),
            BypassIPSEnabled: v.optional(v.boolean()),
            RuleMetadata: v.optional(
              v.strictObject({
                RuleEnabled: v.optional(v.boolean()),
                RuleDescription: v.optional(
                  v.pipe(v.string(), v.maxLength(512)),
                ),
              }),
            ),
          }),
        ),
      ),
      RulesSourceList: v.optional(
        v.strictObject({
          Targets: v.pipe(v.array(v.string()), v.minLength(1)),
          TargetTypes: v.pipe(
            v.array(
              v.picklist(
                values[
                  "FirewallRuleGroup.RulesSource.RulesSourceList.TargetTypes"
                ],
              ),
            ),
            v.minLength(1),
          ),
          GeneratedRulesType: v.picklist(
            values[
              "FirewallRuleGroup.RulesSource.RulesSourceList.GeneratedRulesType"
            ],
          ),
        }),
      ),
    }),
  ),
  RuleVariables: v.optional(ruleVariables),
  ReferenceSets: v.optional(referenceSets),
});

const ipsRuleGroupValue = v.strictObject({
  RulesSource: v.strictObject({ RulesString: rulesString }),
  RuleVariables: v.optional(ruleVariables),
  ReferenceSets: v.optional(referenceSets),
});

const sourceMetadata = v.strictObject({
  SourceArn: v.optional(arn),
  SourceUpdateToken: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/,
        "Expected a token",
      ),
    ),
  ),
});
const summaryConfiguration = v.strictObject({
  RuleOptions: v.array(v.picklist(values["SummaryConfiguration.RuleOptions"])),
});

type Type = (typeof values)["Type"][number];

export type NetworkFirewallRuleGroupKey = {
  RuleGroupArn: string;
  RuleGroupName: string;
};

export type NetworkFirewallRuleGroupUpdateParams = {
  RuleGroup?: v.InferOutput<typeof ruleGroupValue>;
  FirewallRuleGroup?: v.InferOutput<typeof firewallRuleGroupValue>;
  IpsRuleGroup?: v.InferOutput<typeof ipsRuleGroupValue>;
  Description?: string;
  EncryptionConfiguration?: Encryption;
  SourceMetadata?: v.InferOutput<typeof sourceMetadata>;
  SummaryConfiguration?: v.InferOutput<typeof summaryConfiguration>;
  Tags?: Tags;
};

export type NetworkFirewallRuleGroupCreateParams = {
  RuleGroupName: string;
  Type: Type;
  Capacity: number;
} & NetworkFirewallRuleGroupUpdateParams;

export type NetworkFirewallRuleGroupSchema = {
  Key: NetworkFirewallRuleGroupKey;
  CreateParams: NetworkFirewallRuleGroupCreateParams;
  UpdateParams: NetworkFirewallRuleGroupUpdateParams;
  ReadResult: {};
};

const networkFirewallRuleGroup = resource<NetworkFirewallRuleGroupSchema>({
  type: "aws/network-firewall/NetworkFirewallRuleGroup",
  provider: "@notation/aws/resources/network-firewall",
  // It holds only settings, and a policy that uses it blocks the delete.
  deletes: false,
  untested: true,
});

/** The param that holds the rules of each type. */
const GROUPS = ["RuleGroup", "FirewallRuleGroup", "IpsRuleGroup"] as const;
type Group = (typeof GROUPS)[number];
const groupOf = (type: Type): Group =>
  type === "FIREWALL"
    ? "FirewallRuleGroup"
    : type === "IPS"
      ? "IpsRuleGroup"
      : "RuleGroup";

const networkFirewallRuleGroupSchema = networkFirewallRuleGroup.defineSchema({
  RuleGroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: resourceName,
  },
  RuleGroupArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * `STATELESS` and `STATEFUL` are for a firewall policy. `FIREWALL` and
   * `IPS` are for a Next Generation policy.
   */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.Type),
  },
  /** How much the rules can need, now and after each change. */
  Capacity: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(30_000)),
  },
  /** The rules of a classic type: `STATELESS`, `STATEFUL` or `STATEFUL_DOMAIN`. */
  RuleGroup: {
    propertyType: "param",
    presence: "optional",
    value: ruleGroupValue,
  },
  /** The rules of the type `FIREWALL`. */
  FirewallRuleGroup: {
    propertyType: "param",
    presence: "optional",
    value: firewallRuleGroupValue,
  },
  /** The rules of the type `IPS`. */
  IpsRuleGroup: {
    propertyType: "param",
    presence: "optional",
    value: ipsRuleGroupValue,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: descriptionValue,
    default: "",
  },
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: encryptionValue,
  },
  /** The rule group that the rules were copied from. */
  SourceMetadata: {
    propertyType: "param",
    presence: "optional",
    value: sourceMetadata,
  },
  /** What AWS shows of each rule in the summary of the group. */
  SummaryConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: summaryConfiguration,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: networkFirewallTags,
    default: {},
  },
} as const);

/** Settings that an update sends back as AWS has them if config sets none. */
const KEPT = [
  "EncryptionConfiguration",
  "SourceMetadata",
  "SummaryConfiguration",
] as const;

/**
 * Untested. Replacement is disabled. Rules for the traffic of a firewall, which
 * a firewall policy refers to. Create fails when a rule group of the type has
 * the name, and deploy doesn't take it over. Delete fails while a policy uses
 * it.
 *
 * Follows the blueprint `aws/network-firewall/rule-group` at version 1.0.0.
 */
export const NetworkFirewallRuleGroup = refuseCredentials(
  networkFirewallRuleGroupSchema.defineOperations({
    // The blueprint doesn't say what a create with a name in use does, so this
    // looks for one first.
    create: async (params) => {
      const { RuleGroupName, Type } = params;
      const existing = await orMissing(describe({ RuleGroupName, Type }));
      if (existing) throw nameTaken(`${Type} rule group`, RuleGroupName);
      const firewall = networkFirewallClient();
      let RuleGroupArn: string | undefined;
      try {
        const { RuleGroupResponse } = await firewall.createRuleGroup({
          RuleGroupName,
          Type,
          Capacity: params.Capacity,
          ...settingsRequest(params),
          Description: params.Description || undefined,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
        RuleGroupArn = RuleGroupResponse?.RuleGroupArn;
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, firewall.createRuleGroup),
        });
      }
      if (!RuleGroupArn) {
        throw new ResourceCreationUnknownError(
          "Create did not return RuleGroupArn. Check Network Firewall before retrying.",
        );
      }
      return { RuleGroupArn };
    },

    // The type and the capacity can't change, so a read leaves them out.
    read: async (key, context, params) => {
      const live = await describe({ RuleGroupArn: key.RuleGroupArn });
      const group = live.RuleGroupResponse;
      checkState(
        nameOf(key),
        group.RuleGroupStatus,
        { changing: CHANGING, failed: ["ERROR"] },
        context,
      );
      const name = GROUPS.find((entry) => live[entry] !== undefined);
      return {
        RuleGroupArn: key.RuleGroupArn,
        RuleGroupName: group.RuleGroupName,
        ...(name && { [name]: observedRules(params?.[name], live[name]) }),
        Description: group.Description ?? "",
        EncryptionConfiguration: observedEncryption(
          params?.EncryptionConfiguration,
          group.EncryptionConfiguration,
        ),
        ...observedSettings<NetworkFirewallRuleGroupUpdateParams>(
          ["SourceMetadata", "SummaryConfiguration"],
          group as NetworkFirewallRuleGroupUpdateParams,
          params,
        ),
        Tags: tagsOfList(group.Tags, "Key", "Value"),
      } as NetworkFirewallRuleGroupKey & NetworkFirewallRuleGroupUpdateParams;
    },

    update: async (key, patch, params, state, context) =>
      keepContext(context, async () => {
        const { RuleGroupArn } = key;
        const live = await describe({ RuleGroupArn });
        const group = live.RuleGroupResponse;
        checkState(
          nameOf(key),
          group.RuleGroupStatus,
          {
            changing: CHANGING,
            // An update can repair a group that failed before it.
            failed: context?.updated ? ["ERROR"] : [],
          },
          context,
        );
        const changes = Object.keys(patch).some((name) => name !== "Tags");
        if (changes && !context?.updated) {
          const settings = settingsRequest({
            ...params,
            ...Object.fromEntries([
              ...KEPT.map((name) => [name, params[name] ?? group[name]]),
              ...GROUPS.map((name) => [
                name,
                withOtherRules(live[name], state[name], params[name]),
              ]),
            ]),
            SourceMetadata: withToken(
              group.SourceMetadata,
              params.SourceMetadata,
            ),
          });
          try {
            await changeWithToken(nameOf(key), context, () =>
              networkFirewallClient().updateRuleGroup({
                RuleGroupArn,
                UpdateToken: live.UpdateToken,
                ...settings,
                Description: params.Description ?? "",
              } as UpdateRuleGroupInput),
            );
          } catch (error) {
            // An error about the token only makes deploy wait.
            throw ResourceOperationPendingError.is(error)
              ? error
              : explainUnsetSettings(error, settingsOfOthers(settings, params));
          }
          throw waiting(`Network Firewall to update ${nameOf(key)}`, context, {
            updated: true,
          });
        }
        if ("Tags" in patch) {
          await writeTags(RuleGroupArn, group.Tags, params.Tags);
        }
      }),

    delete: ({ RuleGroupArn, RuleGroupName }, _state, context) =>
      deleteAndWait(`the rule group ${RuleGroupName}`, context, {
        read: () => describe({ RuleGroupArn }),
        check: ({ RuleGroupResponse }) =>
          checkState(
            `the rule group ${RuleGroupName}`,
            RuleGroupResponse.RuleGroupStatus,
            { changing: ["UPDATING"], failed: [] },
            context,
          ),
        remove: () => networkFirewallClient().deleteRuleGroup({ RuleGroupArn }),
        advice:
          "Remove it from each firewall policy that uses it, then try again.",
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const before = previous.RuleGroup?.StatefulRuleOptions;
      const after = desired.RuleGroup?.StatefulRuleOptions;
      if (
        ![before, after, before?.RuleOrder, after?.RuleOrder].some(
          isUnknownAfterApply,
        ) &&
        !isUnknownAfterApply(desired.RuleGroup) &&
        before?.RuleOrder !== after?.RuleOrder
      ) {
        return "AWS can't change the RuleOrder of a rule group. Make another rule group with the new order, use it in the policies, and then remove this one.";
      }
      for (const name of GROUPS) {
        for (const part of ["RuleVariables", "ReferenceSets"] as const) {
          const removed = removedMember(
            previous[name]?.[part],
            isUnknownAfterApply(desired[name])
              ? desired[name]
              : desired[name]?.[part],
            `${name}.${part}`,
          );
          if (removed) return cannotRemove(removed);
        }
      }
      for (const name of KEPT) {
        const removed = removedMember(
          name === "EncryptionConfiguration"
            ? previous[name] && {}
            : previous[name],
          desired[name],
          name,
        );
        if (removed) return cannotRemove(removed);
      }
      return undefined;
    },

    deriveParams: ({ config }) => {
      const type = knownValue(config, "Type");
      if (type) {
        const wanted = groupOf(type);
        for (const name of GROUPS) {
          const set = isSet(config, name);
          if (set === (name === wanted)) continue;
          throw new Error(
            set
              ? `A rule group of the type ${type} takes its rules in ${wanted}, not in ${name}.`
              : `A rule group of the type ${type} needs its rules in ${wanted}.`,
          );
        }
        const source = knownValue(config, "RuleGroup")?.RulesSource;
        if (source && !isUnknownAfterApply(source)) {
          const stateless = source.StatelessRulesAndCustomActions !== undefined;
          if (stateless !== (type === "STATELESS")) {
            throw new Error(
              "Only a rule group of the type STATELESS takes StatelessRulesAndCustomActions, and it takes no other rules.",
            );
          }
        }
      }
      return {};
    },
  }),
  {
    reason:
      "Everyone who can read the rule group would see it, and state keeps the rules as plain text.",
  },
);

export type NetworkFirewallRuleGroupInstance = InstanceType<
  typeof NetworkFirewallRuleGroup
>;

const CHANGING = ["UPDATING", "DELETING"];

const nameOf = ({ RuleGroupName }: { RuleGroupName: string }) =>
  `the rule group ${RuleGroupName}`;

const cannotRemove = (path: string) =>
  `AWS doesn't say whether an update that leaves out ${path} removes it. Set it to another value, or make another rule group without it.`;

const describe = (
  address: { RuleGroupArn: string } | { RuleGroupName: string; Type: Type },
): Promise<DescribeRuleGroupOutput> =>
  readOrMissing(NAME, () => networkFirewallClient().describeRuleGroup(address));

const settingsRequest = (params: NetworkFirewallRuleGroupUpdateParams) =>
  ({
    RuleGroup: params.RuleGroup,
    FirewallRuleGroup: params.FirewallRuleGroup,
    IpsRuleGroup: params.IpsRuleGroup,
    EncryptionConfiguration: params.EncryptionConfiguration,
    SourceMetadata: params.SourceMetadata,
    SummaryConfiguration: params.SummaryConfiguration,
  }) as Partial<CreateRuleGroupInput>;

type Rules = {
  RulesSource?: object;
  RuleVariables?: object;
  ReferenceSets?: object;
};

/**
 * Returns the rules of config with the variables, references and custom actions
 * that someone else added. The read doesn't show them, and AWS doesn't say what
 * an update that leaves them out does.
 */
function withOtherRules(
  live: Rules | undefined,
  previous: Rules | undefined,
  wanted: Rules | undefined,
): Rules | undefined {
  if (!wanted || !live) return wanted;
  const added = (part: "RuleVariables" | "ReferenceSets") => {
    const members = withLiveMembers(live[part], previous?.[part], wanted[part]);
    return members && Object.keys(members).length > 0
      ? { [part]: members }
      : {};
  };
  const statelessOf = (rules: Rules | undefined) =>
    (
      rules?.RulesSource as
        | { StatelessRulesAndCustomActions?: { CustomActions?: unknown } }
        | undefined
    )?.StatelessRulesAndCustomActions;
  const stateless = statelessOf(wanted);
  const CustomActions = withLiveMembers(
    statelessOf(live)?.CustomActions,
    statelessOf(previous)?.CustomActions,
    stateless?.CustomActions,
  );
  return {
    ...wanted,
    ...added("RuleVariables"),
    ...added("ReferenceSets"),
    ...(stateless &&
      Array.isArray(CustomActions) &&
      CustomActions.length > 0 && {
        RulesSource: {
          ...wanted.RulesSource,
          StatelessRulesAndCustomActions: { ...stateless, CustomActions },
        },
      }),
  };
}

type Source = NetworkFirewallRuleGroupUpdateParams["SourceMetadata"];

/** Adds the live token, which belongs to one version of the same source. */
const withToken = (live: Source, wanted: Source): Source =>
  wanted && live?.SourceUpdateToken && live.SourceArn === wanted.SourceArn
    ? { SourceUpdateToken: live.SourceUpdateToken, ...wanted }
    : (wanted ?? live);

/** The lists whose order changes what the rules do. */
const ORDERED = new Set([
  "StatefulRules",
  "FirewallRules",
  "RuleOptions",
  "Settings",
]);

/**
 * Returns the rules of config if AWS has the same ones. AWS can fill in
 * members, and the blueprint doesn't say which. So this shows only the ones
 * that config sets.
 */
function observedRules(config: unknown, live: unknown): unknown {
  const wanted = canonical(arranged(config), ORDERED);
  const found = canonical(
    config === undefined
      ? live
      : onlyConfigured(arranged(live), arranged(config)),
    ORDERED,
  );
  return inFormOf(config, wanted, found, ORDERED);
}

/** Puts stateless rules in the order that AWS applies them. */
function arranged(group: unknown): unknown {
  if (!isPlainObject(group) || !isPlainObject(group.RulesSource)) return group;
  const source = group.RulesSource;
  const text = source.RulesString;
  const stateless = source.StatelessRulesAndCustomActions;
  return {
    ...group,
    RulesSource: {
      ...source,
      ...(typeof text === "string" && { RulesString: text.trim() }),
      ...(isPlainObject(stateless) &&
        Array.isArray(stateless.StatelessRules) && {
          StatelessRulesAndCustomActions: {
            ...stateless,
            StatelessRules: [...stateless.StatelessRules].sort(
              (a, b) => a.Priority - b.Priority,
            ),
          },
        }),
    },
  };
}
