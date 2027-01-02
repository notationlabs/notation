// Checking level: untested
import { resource } from "@notation/resource";
import type { PolicyDocument } from "src/resources/utils/policy-document";
import { route53ResolverClient } from "./client";
import { arnOf, sharingPolicy, sharingPolicyValue } from "./sharing-policy";

const NAME = "Route53ResolverResolverQueryLogConfigPolicy";

type Policy = { ResolverQueryLogConfigPolicy: PolicyDocument };

export type Route53ResolverResolverQueryLogConfigPolicySchema = {
  Key: { Arn: string };
  CreateParams: { Arn: string } & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const policy = sharingPolicy({
  name: NAME,
  get: async (Arn) =>
    (await route53ResolverClient().getResolverQueryLogConfigPolicy({ Arn }))
      .ResolverQueryLogConfigPolicy,
  put: (Arn, ResolverQueryLogConfigPolicy) =>
    route53ResolverClient().putResolverQueryLogConfigPolicy({
      Arn,
      ResolverQueryLogConfigPolicy,
    }),
});

/**
 * Untested. Replacement is disabled. Shares a query log configuration with other
 * accounts. Create fails when there is a policy, and deploy doesn't take it
 * over. If someone else writes one between the read and the create, deploy
 * overwrites it. AWS has no call that deletes the policy, so delete fails until
 * the sharing has ended in AWS.
 *
 * Follows the blueprint `aws/route53resolver/resolver-query-log-config-policy` at version 1.0.0.
 */
export const Route53ResolverResolverQueryLogConfigPolicy =
  resource<Route53ResolverResolverQueryLogConfigPolicySchema>({
    type: "aws/route53resolver/Route53ResolverResolverQueryLogConfigPolicy",
    provider: "@notation/aws/resources/route53resolver",
    // Delete removes no policy.
    deletes: false,
    untested: true,
    // A put replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
  })
    .defineSchema({
      /** The ARN of a query log configuration. */
      Arn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: arnOf("resolver-query-log-config", "a query log configuration"),
      },
      /** The accounts that get the share, and what they can do with it. */
      ResolverQueryLogConfigPolicy: {
        propertyType: "param",
        presence: "required",
        value: sharingPolicyValue,
      },
    } as const)
    .defineOperations({
      create: ({ Arn, ResolverQueryLogConfigPolicy }) =>
        policy.create(Arn, ResolverQueryLogConfigPolicy),
      read: async ({ Arn }, _context, params) => ({
        Arn,
        ResolverQueryLogConfigPolicy: await policy.read(
          Arn,
          params?.ResolverQueryLogConfigPolicy,
        ),
      }),
      update: ({ Arn }, _patch, { ResolverQueryLogConfigPolicy }) =>
        policy.update(Arn, ResolverQueryLogConfigPolicy),
      delete: ({ Arn }) => policy.delete(Arn),
    });

export type Route53ResolverResolverQueryLogConfigPolicyInstance = InstanceType<
  typeof Route53ResolverResolverQueryLogConfigPolicy
>;
