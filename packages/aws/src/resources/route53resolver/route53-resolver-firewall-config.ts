// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { route53ResolverClient } from "./client";
import { vpcId, vpcSetting } from "./vpc-setting";

const values = (
  await optionalPackage(
    "route53resolver",
    () => import("@notation/blueprints-aws-route53resolver/firewall-config"),
  )
).values;

type FailOpen = (typeof values)["FirewallFailOpen"][number];

export type Route53ResolverFirewallConfigSchema = {
  Key: { ResourceId: string };
  CreateParams: { ResourceId: string; FirewallFailOpen: FailOpen };
  UpdateParams: { FirewallFailOpen: FailOpen };
  ReadResult: {};
};

const setting = vpcSetting<FailOpen>({
  name: "FirewallFailOpen",
  unset: "DISABLED",
  read: async (ResourceId) =>
    (await route53ResolverClient().getFirewallConfig({ ResourceId }))
      .FirewallConfig.FirewallFailOpen,
  settled: {
    ENABLED: "ENABLED",
    DISABLED: "DISABLED",
    USE_LOCAL_RESOURCE_SETTING: "USE_LOCAL_RESOURCE_SETTING",
  },
  write: (ResourceId, FirewallFailOpen) =>
    route53ResolverClient().updateFirewallConfig({
      ResourceId,
      FirewallFailOpen,
    }),
});

/**
 * Untested. Replacement is disabled. Whether a VPC still answers DNS queries
 * when DNS Firewall doesn't respond. Create fails if someone has already changed
 * the setting from `DISABLED`, and deploy doesn't take it over. Delete sets it
 * to `DISABLED`, unless someone else has changed it since.
 *
 * Follows the blueprint `aws/route53resolver/firewall-config` at version 1.0.0.
 */
export const Route53ResolverFirewallConfig =
  resource<Route53ResolverFirewallConfigSchema>({
    type: "aws/route53resolver/Route53ResolverFirewallConfig",
    provider: "@notation/aws/resources/route53resolver",
    deletes: false,
    untested: true,
    // The setting always exists, whoever set it.
    requireCreateResult: true,
  })
    .defineSchema({
      /** The ID of the VPC. */
      ResourceId: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: vpcId,
      },
      /**
       * `ENABLED` lets queries through while DNS Firewall doesn't respond, and
       * `DISABLED` blocks them.
       */
      FirewallFailOpen: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(values.FirewallFailOpen),
      },
    } as const)
    .defineOperations({
      create: ({ ResourceId, FirewallFailOpen }, context) =>
        setting.create(ResourceId, FirewallFailOpen, context),
      read: async ({ ResourceId }, context) => ({
        ResourceId,
        FirewallFailOpen: await setting.read(ResourceId, context),
      }),
      update: ({ ResourceId }, _patch, { FirewallFailOpen }, _state, context) =>
        setting.update(ResourceId, FirewallFailOpen, context),
      delete: ({ ResourceId }, state, context) =>
        setting.delete(ResourceId, state?.FirewallFailOpen, context),
    });

export type Route53ResolverFirewallConfigInstance = InstanceType<
  typeof Route53ResolverFirewallConfig
>;
