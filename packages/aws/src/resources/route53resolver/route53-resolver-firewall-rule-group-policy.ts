// Checking level: untested
import { resource } from "@notation/resource";
import type { PolicyDocument } from "src/resources/utils/policy-document";
import { route53ResolverClient } from "./client";
import { Route53ResolverFirewallRuleGroup } from "./route53-resolver-firewall-rule-group";
import { arnOf, sharingPolicy, sharingPolicyValue } from "./sharing-policy";

const NAME = "Route53ResolverFirewallRuleGroupPolicy";

type Policy = { FirewallRuleGroupPolicy: PolicyDocument };

export type Route53ResolverFirewallRuleGroupPolicySchema = {
  Key: { Arn: string };
  CreateParams: { Arn: string } & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const policy = sharingPolicy({
  name: NAME,
  get: async (Arn) =>
    (await route53ResolverClient().getFirewallRuleGroupPolicy({ Arn }))
      .FirewallRuleGroupPolicy,
  put: (Arn, FirewallRuleGroupPolicy) =>
    route53ResolverClient().putFirewallRuleGroupPolicy({
      Arn,
      FirewallRuleGroupPolicy,
    }),
});

/**
 * Untested. Replacement is disabled. Shares a firewall rule group with other
 * accounts. Create fails when there is a policy, and deploy doesn't take it
 * over. If someone else writes one between the read and the create, deploy
 * overwrites it. AWS has no call that deletes the policy, so delete fails until
 * the sharing has ended in AWS.
 *
 * Follows the blueprint `aws/route53resolver/firewall-rule-group-policy` at version 1.0.0.
 */
export const Route53ResolverFirewallRuleGroupPolicy =
  resource<Route53ResolverFirewallRuleGroupPolicySchema>({
    type: "aws/route53resolver/Route53ResolverFirewallRuleGroupPolicy",
    provider: "@notation/aws/resources/route53resolver",
    // Delete removes no policy.
    deletes: false,
    untested: true,
    // A put replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
    // The policy belongs to the group that it shares.
    blocksDeleteOf: [Route53ResolverFirewallRuleGroup.type],
  })
    .defineSchema({
      /** The ARN of a firewall rule group. */
      Arn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: arnOf("firewall-rule-group", "a firewall rule group"),
      },
      /** The accounts that get the share, and what they can do with it. */
      FirewallRuleGroupPolicy: {
        propertyType: "param",
        presence: "required",
        value: sharingPolicyValue,
      },
    } as const)
    .defineOperations({
      create: ({ Arn, FirewallRuleGroupPolicy }) =>
        policy.create(Arn, FirewallRuleGroupPolicy),
      read: async ({ Arn }, _context, params) => ({
        Arn,
        FirewallRuleGroupPolicy: await policy.read(
          Arn,
          params?.FirewallRuleGroupPolicy,
        ),
      }),
      update: ({ Arn }, _patch, { FirewallRuleGroupPolicy }) =>
        policy.update(Arn, FirewallRuleGroupPolicy),
      delete: ({ Arn }) => policy.delete(Arn),
    });

export type Route53ResolverFirewallRuleGroupPolicyInstance = InstanceType<
  typeof Route53ResolverFirewallRuleGroupPolicy
>;
