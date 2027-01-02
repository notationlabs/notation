// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { route53ResolverClient } from "./client";
import { vpcId, vpcSetting } from "./vpc-setting";

const values = (
  await optionalPackage(
    "route53resolver",
    () =>
      import("@notation/blueprints-aws-route53resolver/resolver-dnssec-config"),
  )
).values;

type Validation = (typeof values)["Validation"][number];

export type Route53ResolverResolverDnssecConfigSchema = {
  Key: { ResourceId: string };
  CreateParams: { ResourceId: string; Validation: Validation };
  UpdateParams: { Validation: Validation };
  ReadResult: {};
};

const setting = vpcSetting<Validation>({
  name: "DNSSEC validation",
  // The blueprint doesn't name the default. With any other value, someone has
  // turned the validation on, or left the decision to a Route 53 Profile.
  unset: "DISABLE",
  read: async (ResourceId) =>
    (await route53ResolverClient().getResolverDnssecConfig({ ResourceId }))
      .ResolverDNSSECConfig.ValidationStatus,
  settled: {
    ENABLED: "ENABLE",
    DISABLED: "DISABLE",
    USE_LOCAL_RESOURCE_SETTING: "USE_LOCAL_RESOURCE_SETTING",
  },
  write: (ResourceId, Validation) =>
    route53ResolverClient().updateResolverDnssecConfig({
      ResourceId,
      Validation,
    }),
});

/**
 * Untested. Replacement is disabled. Whether Resolver checks the DNSSEC
 * signatures of the answers that a VPC gets. Create fails if someone has already
 * changed the setting from `DISABLE`, and deploy doesn't take it over. Delete
 * sets it to `DISABLE`, unless someone else has changed it since.
 *
 * Follows the blueprint `aws/route53resolver/resolver-dnssec-config` at version 1.0.0.
 */
export const Route53ResolverResolverDnssecConfig =
  resource<Route53ResolverResolverDnssecConfigSchema>({
    type: "aws/route53resolver/Route53ResolverResolverDnssecConfig",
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
      /** Whether Resolver checks the signatures. */
      Validation: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(values.Validation),
      },
    } as const)
    .defineOperations({
      create: ({ ResourceId, Validation }, context) =>
        setting.create(ResourceId, Validation, context),
      read: async ({ ResourceId }, context) => ({
        ResourceId,
        Validation: await setting.read(ResourceId, context),
      }),
      update: ({ ResourceId }, _patch, { Validation }, _state, context) =>
        setting.update(ResourceId, Validation, context),
      delete: ({ ResourceId }, state, context) =>
        setting.delete(ResourceId, state?.Validation, context),
    });

export type Route53ResolverResolverDnssecConfigInstance = InstanceType<
  typeof Route53ResolverResolverDnssecConfig
>;
