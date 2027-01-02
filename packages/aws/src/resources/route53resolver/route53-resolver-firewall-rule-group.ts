// Checking level: untested
import * as v from "valibot";
import { resource, ResourceDeletionRefusedError } from "@notation/resource";
import { readOrMissing } from "src/resources/utils/calls";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";
import {
  allEntries,
  createOnce,
  deleteAndWait,
  listRules,
  nameValue,
  readTags,
  resolverTags,
  writeTags,
} from "./shared";

const NAME = "Route53ResolverFirewallRuleGroup";

export type Route53ResolverFirewallRuleGroupKey = { Id: string };
export type Route53ResolverFirewallRuleGroupCreateParams = {
  Name: string;
  Tags?: Tags;
};
export type Route53ResolverFirewallRuleGroupSchema = {
  Key: Route53ResolverFirewallRuleGroupKey;
  CreateParams: Route53ResolverFirewallRuleGroupCreateParams;
  UpdateParams: { Tags?: Tags };
  ReadResult: { Arn: string };
};

/**
 * Untested. Replacement is disabled. A group of DNS Firewall rules. Each create
 * makes a new group, also if another one has the same name. Delete refuses a
 * group that still has rules.
 *
 * Follows the blueprint `aws/route53resolver/firewall-rule-group` at version 1.0.0.
 */
export const Route53ResolverFirewallRuleGroup =
  resource<Route53ResolverFirewallRuleGroupSchema>({
    type: "aws/route53resolver/Route53ResolverFirewallRuleGroup",
    provider: "@notation/aws/resources/route53resolver",
    deletes: false,
    untested: true,
  })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: nameValue,
      },
      Tags: {
        propertyType: "param",
        presence: "optional",
        value: resolverTags,
        default: {},
      },
      /** The ID, which starts with `rslvr-frg-`. */
      Id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Arn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async ({ Name, Tags }, context) => {
        const { Id } = await createOnce(`the rule group ${Name}`, context, {
          find: findByToken,
          send: async (CreatorRequestId) =>
            (
              await route53ResolverClient().createFirewallRuleGroup({
                CreatorRequestId,
                Name,
                Tags: tagList(Tags, "Key", "Value"),
              })
            ).FirewallRuleGroup,
        });
        return { Id };
      },

      // The name can't change, so a read leaves it out.
      read: async ({ Id }, context) => {
        const group = await getGroup(Id);
        checkState(
          nameOf(Id),
          group.Status,
          { changing: ["UPDATING", "DELETING"], failed: [] },
          context,
        );
        return { Id, Arn: group.Arn, Tags: await readTags(NAME, group.Arn) };
      },

      update: ({ Id }, _patch, { Tags }, _state, context) =>
        keepContext(context, async () => {
          const { Arn } = await getGroup(Id);
          await writeTags(NAME, Arn, Tags);
        }),

      delete: ({ Id }, _state, context) =>
        deleteAndWait(nameOf(Id), context, {
          read: () => getGroup(Id),
          changing: ["UPDATING"],
          // AWS doesn't say what happens to the rules of a deleted group.
          check: async () => {
            const rules = await listRules(Id);
            if (rules.length === 0) return;
            throw new ResourceDeletionRefusedError(
              `${nameOf(Id)} still has ${rules.length} rules that this deployment didn't delete: ${rules.map(({ Name }) => Name).join(", ")}. Delete them if nobody needs them, then try again.`,
            );
          },
          remove: () =>
            route53ResolverClient().deleteFirewallRuleGroup({
              FirewallRuleGroupId: Id,
            }),
          advice:
            "Remove its associations with VPCs and Route 53 Profiles, then try again.",
        }),
    });

export type Route53ResolverFirewallRuleGroupInstance = InstanceType<
  typeof Route53ResolverFirewallRuleGroup
>;

const nameOf = (Id: string) => `the firewall rule group ${Id}`;

const getGroup = async (FirewallRuleGroupId: string) =>
  (
    await readOrMissing(NAME, () =>
      route53ResolverClient().getFirewallRuleGroup({ FirewallRuleGroupId }),
    )
  ).FirewallRuleGroup;

async function findByToken(token: string) {
  const groups = await allEntries(async (NextToken) => {
    const page = await route53ResolverClient().listFirewallRuleGroups({
      NextToken,
    });
    return { entries: page.FirewallRuleGroups, next: page.NextToken };
  });
  return groups.find(({ CreatorRequestId }) => CreatorRequestId === token);
}
