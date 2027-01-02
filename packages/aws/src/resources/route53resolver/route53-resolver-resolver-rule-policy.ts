// Checking level: untested
import { resource } from "@notation/resource";
import type { PolicyDocument } from "src/resources/utils/policy-document";
import { route53ResolverClient } from "./client";
import { arnOf, sharingPolicy, sharingPolicyValue } from "./sharing-policy";

const NAME = "Route53ResolverResolverRulePolicy";

type Policy = { ResolverRulePolicy: PolicyDocument };

export type Route53ResolverResolverRulePolicySchema = {
  Key: { Arn: string };
  CreateParams: { Arn: string } & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const policy = sharingPolicy({
  name: NAME,
  get: async (Arn) =>
    (await route53ResolverClient().getResolverRulePolicy({ Arn }))
      .ResolverRulePolicy,
  put: (Arn, ResolverRulePolicy) =>
    route53ResolverClient().putResolverRulePolicy({
      Arn,
      ResolverRulePolicy,
    }),
});

/**
 * Untested. Replacement is disabled. Shares a Resolver rule with other
 * accounts. Create fails when there is a policy, and deploy doesn't take it
 * over. If someone else writes one between the read and the create, deploy
 * overwrites it. AWS has no call that deletes the policy, so delete fails until
 * the sharing has ended in AWS.
 *
 * Follows the blueprint `aws/route53resolver/resolver-rule-policy` at version 1.0.0.
 */
export const Route53ResolverResolverRulePolicy =
  resource<Route53ResolverResolverRulePolicySchema>({
    type: "aws/route53resolver/Route53ResolverResolverRulePolicy",
    provider: "@notation/aws/resources/route53resolver",
    // Delete removes no policy.
    deletes: false,
    untested: true,
    // A put replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
  })
    .defineSchema({
      /** The ARN of a Resolver rule. */
      Arn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: arnOf("resolver-rule", "a Resolver rule"),
      },
      /** The accounts that get the share, and what they can do with it. */
      ResolverRulePolicy: {
        propertyType: "param",
        presence: "required",
        value: sharingPolicyValue,
      },
    } as const)
    .defineOperations({
      create: ({ Arn, ResolverRulePolicy }) =>
        policy.create(Arn, ResolverRulePolicy),
      read: async ({ Arn }, _context, params) => ({
        Arn,
        ResolverRulePolicy: await policy.read(Arn, params?.ResolverRulePolicy),
      }),
      update: ({ Arn }, _patch, { ResolverRulePolicy }) =>
        policy.update(Arn, ResolverRulePolicy),
      delete: ({ Arn }) => policy.delete(Arn),
    });

export type Route53ResolverResolverRulePolicyInstance = InstanceType<
  typeof Route53ResolverResolverRulePolicy
>;
