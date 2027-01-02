// Checking level: untested
import * as v from "valibot";
import type { UpdateFirewallRuleGroupAssociationInput } from "@notation/blueprints-aws-route53resolver";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  sameValue,
} from "@notation/resource";
import { change, readOrMissing } from "src/resources/utils/calls";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";
import { Route53ResolverFirewallRuleGroup } from "./route53-resolver-firewall-rule-group";
import {
  allEntries,
  createOnce,
  deleteAndWait,
  id,
  inSteps,
  mayExist,
  nameValue,
  readTags,
  resolverTags,
  writeTags,
} from "./shared";

const NAME = "Route53ResolverFirewallRuleGroupAssociation";

const values = (
  await optionalPackage(
    "route53resolver",
    () =>
      import("@notation/blueprints-aws-route53resolver/firewall-rule-group-association"),
  )
).values;

export type Route53ResolverFirewallRuleGroupAssociationKey = { Id: string };
export type Route53ResolverFirewallRuleGroupAssociationUpdateParams = {
  Priority: number;
  Name: string;
  MutationProtection?: (typeof values)["MutationProtection"][number];
  Tags?: Tags;
};
export type Route53ResolverFirewallRuleGroupAssociationCreateParams = {
  FirewallRuleGroupId: string;
  VpcId: string;
} & Route53ResolverFirewallRuleGroupAssociationUpdateParams;
export type Route53ResolverFirewallRuleGroupAssociationSchema = {
  Key: Route53ResolverFirewallRuleGroupAssociationKey;
  CreateParams: Route53ResolverFirewallRuleGroupAssociationCreateParams;
  UpdateParams: Route53ResolverFirewallRuleGroupAssociationUpdateParams;
  ReadResult: { Arn: string };
};

/**
 * Untested. Replacement is disabled. Applies a group of DNS Firewall rules to a
 * VPC. Create fails when the VPC already uses the group, and deploy doesn't
 * take that association over. Deploy turns `MutationProtection` off only if
 * config does, and delete refuses an association that has it.
 *
 * Follows the blueprint `aws/route53resolver/firewall-rule-group-association` at version 1.0.0.
 */
export const Route53ResolverFirewallRuleGroupAssociation =
  resource<Route53ResolverFirewallRuleGroupAssociationSchema>({
    type: "aws/route53resolver/Route53ResolverFirewallRuleGroupAssociation",
    provider: "@notation/aws/resources/route53resolver",
    deletes: false,
    untested: true,
    // A group has to leave every VPC before AWS deletes it.
    blocksDeleteOf: [Route53ResolverFirewallRuleGroup.type],
  })
    .defineSchema({
      /** The ID of the rule group. */
      FirewallRuleGroupId: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: id,
      },
      VpcId: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: id,
      },
      /**
       * The place of the group among those of the VPC, which has to be unique.
       * The lowest number comes first.
       */
      Priority: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(v.number(), v.integer()),
      },
      Name: {
        propertyType: "param",
        presence: "required",
        value: nameValue,
      },
      /** Whether AWS refuses to change or remove the association. */
      MutationProtection: {
        propertyType: "param",
        presence: "optional",
        value: v.picklist(values.MutationProtection),
      },
      Tags: {
        propertyType: "param",
        presence: "optional",
        value: resolverTags,
        default: {},
      },
      /** The ID, which starts with `rslvr-frgassoc-`. */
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
      create: async (params, context) => {
        const { FirewallRuleGroupId, VpcId } = params;
        const what = `the association of ${FirewallRuleGroupId} with ${VpcId}`;
        if (!mayExist(context)) {
          // AWS doesn't say whether a second one fails.
          const other = (await list({ FirewallRuleGroupId, VpcId })).find(
            ({ Status }) => Status !== "DELETING",
          );
          if (other) {
            throw new Error(
              `${VpcId} already uses the rule group ${FirewallRuleGroupId}, and Notation can't confirm that this deployment set that up. If an earlier deploy was interrupted, it may have done so. Check the association ${other.Id} in AWS. Delete it and deploy again only if it is yours.`,
            );
          }
        }
        const { Id } = await createOnce(what, context, {
          find: async (token) =>
            (await list({ FirewallRuleGroupId, VpcId })).find(
              ({ CreatorRequestId }) => CreatorRequestId === token,
            ),
          send: async (CreatorRequestId) =>
            (
              await route53ResolverClient().associateFirewallRuleGroup({
                CreatorRequestId,
                FirewallRuleGroupId,
                VpcId,
                Priority: params.Priority,
                Name: params.Name,
                MutationProtection: params.MutationProtection,
                Tags: tagList(params.Tags, "Key", "Value"),
              })
            ).FirewallRuleGroupAssociation,
        });
        return { Id };
      },

      // The group and the VPC can't change, so a read leaves them out.
      read: async ({ Id }, context) => {
        const live = await get(Id);
        checkState(nameOf(Id), live.Status, { changing, failed: [] }, context);
        return {
          Id,
          Arn: live.Arn,
          Priority: live.Priority,
          Name: live.Name,
          MutationProtection: live.MutationProtection ?? "DISABLED",
          Tags: await readTags(NAME, live.Arn),
        };
      },

      update: ({ Id }, patch, params, _state, context) =>
        inSteps<Step>(nameOf(Id), context, {
          settle: async () => {
            const { Status } = await get(Id);
            checkState(nameOf(Id), Status, { changing, failed: [] }, context);
          },
          plan: async () => {
            const live = await get(Id);
            return [
              ...settingSteps(live, params),
              ...("Tags" in patch ? [{ tagsOf: live.Arn }] : []),
            ];
          },
          send: (step) =>
            "tagsOf" in step
              ? writeTags(NAME, step.tagsOf, params.Tags)
              : change(() =>
                  route53ResolverClient().updateFirewallRuleGroupAssociation({
                    FirewallRuleGroupAssociationId: Id,
                    ...step.set,
                  }),
                ),
        }),

      delete: ({ Id }, _state, context) =>
        deleteAndWait(nameOf(Id), context, {
          read: () => get(Id),
          changing,
          check: ({ MutationProtection }) => {
            if (MutationProtection !== "ENABLED") return;
            throw new ResourceDeletionRefusedError(
              `${nameOf(Id)} has MutationProtection. Set it to "DISABLED" and deploy, and then delete it.`,
            );
          },
          remove: () =>
            route53ResolverClient().disassociateFirewallRuleGroup({
              FirewallRuleGroupAssociationId: Id,
            }),
          advice: "Check the association in AWS, then try again.",
        }),

      rejectChange: (previous, desired, { replace }) => {
        if (replace || !desired) return undefined;
        if (previous.MutationProtection === undefined) return undefined;
        if (desired.MutationProtection === undefined) {
          return 'Set MutationProtection to "DISABLED" instead of removing it.';
        }
        const changed = (["Priority", "Name"] as const).find(
          (name) =>
            !isUnknownAfterApply(desired[name]) &&
            !sameValue(previous[name], desired[name]),
        );
        return changed &&
          previous.MutationProtection === "ENABLED" &&
          desired.MutationProtection === "ENABLED"
          ? protectedChange(changed)
          : undefined;
      },
    });

export type Route53ResolverFirewallRuleGroupAssociationInstance = InstanceType<
  typeof Route53ResolverFirewallRuleGroupAssociation
>;

type Settings = Omit<
  UpdateFirewallRuleGroupAssociationInput,
  "FirewallRuleGroupAssociationId"
>;
type Step = { set: Settings } | { tagsOf: string };

const changing = ["UPDATING", "DELETING"];

const nameOf = (Id: string) => `the firewall rule group association ${Id}`;

const protectedChange = (name: string) =>
  `The association has MutationProtection, so AWS refuses another ${name}. To change it, set MutationProtection to "DISABLED" in the same deploy.`;

/** AWS changes nothing else while the protection is on, so it goes off first. */
function settingSteps(
  live: Settings,
  wanted: Route53ResolverFirewallRuleGroupAssociationUpdateParams,
): Step[] {
  const { Priority, Name } = wanted;
  const MutationProtection =
    wanted.MutationProtection ?? live.MutationProtection;
  const moves = live.Priority !== Priority || live.Name !== Name;
  const isProtected = live.MutationProtection === "ENABLED";
  if (moves && isProtected && MutationProtection === "ENABLED") {
    throw new Error(
      protectedChange(live.Priority !== Priority ? "Priority" : "Name"),
    );
  }
  const steps: Step[] = [];
  if (isProtected && MutationProtection === "DISABLED") {
    steps.push({ set: { MutationProtection } });
  }
  if (moves) {
    steps.push({ set: { Priority, Name, MutationProtection } });
  } else if (
    !isProtected &&
    MutationProtection &&
    MutationProtection !== (live.MutationProtection ?? "DISABLED")
  ) {
    steps.push({ set: { MutationProtection } });
  }
  return steps;
}

const get = async (FirewallRuleGroupAssociationId: string) =>
  (
    await readOrMissing(NAME, () =>
      route53ResolverClient().getFirewallRuleGroupAssociation({
        FirewallRuleGroupAssociationId,
      }),
    )
  ).FirewallRuleGroupAssociation;

const list = (filter: { FirewallRuleGroupId: string; VpcId: string }) =>
  change(() =>
    allEntries(async (NextToken) => {
      const page =
        await route53ResolverClient().listFirewallRuleGroupAssociations({
          ...filter,
          NextToken,
        });
      return {
        entries: page.FirewallRuleGroupAssociations,
        next: page.NextToken,
      };
    }),
  );
