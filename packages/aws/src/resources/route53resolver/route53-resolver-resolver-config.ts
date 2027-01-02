// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { route53ResolverClient } from "./client";
import { vpcId, vpcSetting } from "./vpc-setting";

const values = (
  await optionalPackage(
    "route53resolver",
    () => import("@notation/blueprints-aws-route53resolver/resolver-config"),
  )
).values;

type Flag = (typeof values)["AutodefinedReverseFlag"][number];

export type Route53ResolverResolverConfigSchema = {
  Key: { ResourceId: string };
  CreateParams: { ResourceId: string; AutodefinedReverseFlag: Flag };
  UpdateParams: { AutodefinedReverseFlag: Flag };
  ReadResult: {};
};

const setting = vpcSetting<Flag>({
  name: "AutodefinedReverseFlag",
  unset: "ENABLE",
  read: async (ResourceId) =>
    (await route53ResolverClient().getResolverConfig({ ResourceId }))
      .ResolverConfig.AutodefinedReverse,
  settled: {
    ENABLED: "ENABLE",
    DISABLED: "DISABLE",
    USE_LOCAL_RESOURCE_SETTING: "USE_LOCAL_RESOURCE_SETTING",
  },
  write: (ResourceId, AutodefinedReverseFlag) =>
    route53ResolverClient().updateResolverConfig({
      ResourceId,
      AutodefinedReverseFlag,
    }),
});

/**
 * Untested. Replacement is disabled. Whether Resolver makes rules for reverse
 * DNS lookups in a VPC. Create fails if someone has already changed the setting
 * from `ENABLE`, and deploy doesn't take it over. Delete sets it to `ENABLE`,
 * unless someone else has changed it since.
 *
 * Follows the blueprint `aws/route53resolver/resolver-config` at version 1.0.0.
 */
export const Route53ResolverResolverConfig =
  resource<Route53ResolverResolverConfigSchema>({
    type: "aws/route53resolver/Route53ResolverResolverConfig",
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
      /** Whether Resolver makes the rules for reverse lookups. */
      AutodefinedReverseFlag: {
        propertyType: "param",
        presence: "required",
        value: v.picklist(values.AutodefinedReverseFlag),
      },
    } as const)
    .defineOperations({
      create: ({ ResourceId, AutodefinedReverseFlag }, context) =>
        setting.create(ResourceId, AutodefinedReverseFlag, context),
      read: async ({ ResourceId }, context) => ({
        ResourceId,
        AutodefinedReverseFlag: await setting.read(ResourceId, context),
      }),
      update: (
        { ResourceId },
        _patch,
        { AutodefinedReverseFlag },
        _state,
        context,
      ) => setting.update(ResourceId, AutodefinedReverseFlag, context),
      delete: ({ ResourceId }, state, context) =>
        setting.delete(ResourceId, state?.AutodefinedReverseFlag, context),
    });

export type Route53ResolverResolverConfigInstance = InstanceType<
  typeof Route53ResolverResolverConfig
>;
