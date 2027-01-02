// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource, sameValue } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateWebAppInput,
  DescribeWebAppOutput,
  UpdateWebAppInput,
} from "@notation/blueprints-aws-transfer";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { transferFamilyClient } from "./client";
import { readOrMissing, remove, setTags, tagsOf } from "./shared";

const values = (
  await optionalPackage(
    "transfer",
    () => import("@notation/blueprints-aws-transfer/web-app"),
  )
).values;

const identityProviderDetails = v.strictObject({
  IdentityCenterConfig: v.strictObject({
    /** The instance of IAM Identity Center. It can't change. */
    InstanceArn: v.pipe(
      v.string(),
      v.regex(
        /^arn:[\w-]+:sso:::instance\/(sso)?ins-[a-zA-Z0-9-.]{16}$/,
        "Expected the ARN of an instance of IAM Identity Center",
      ),
    ),
    /** The role that the web app uses to reach the files. */
    Role: v.pipe(
      v.string(),
      v.regex(/^arn:.*role\/\S+$/, "Expected the ARN of a role"),
    ),
  }),
});

const endpointDetails = v.strictObject({
  Vpc: v.strictObject({
    /** It can't change. */
    VpcId: v.string(),
    SubnetIds: v.pipe(v.array(v.string()), v.minLength(1)),
    /** AWS only takes them when it creates the web app. */
    SecurityGroupIds: v.optional(
      v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.regex(
              /^sg-[0-9a-f]{8,17}$/,
              "Expected the ID of a security group",
            ),
          ),
        ),
        v.minLength(1),
      ),
    ),
    /** AWS uses `DUALSTACK` if you leave it out. */
    IpAddressType: v.optional(
      v.picklist(values["EndpointDetails.Vpc.IpAddressType"]),
    ),
  }),
});

const webAppUnits = v.strictObject({
  /** How many sessions the web app can have at once, and what it costs. */
  Provisioned: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

type Settings = {
  IdentityProviderDetails: v.InferOutput<typeof identityProviderDetails>;
  AccessEndpoint?: string;
  WebAppUnits?: v.InferOutput<typeof webAppUnits>;
  EndpointDetails?: v.InferOutput<typeof endpointDetails>;
};

export type TransferFamilyWebAppUpdateParams = Settings & { Tags?: Tags };

export type TransferFamilyWebAppSchema = {
  Key: { WebAppId: string };
  CreateParams: TransferFamilyWebAppUpdateParams & {
    WebAppEndpointPolicy?: (typeof values)["WebAppEndpointPolicy"][number];
  };
  UpdateParams: TransferFamilyWebAppUpdateParams;
  ReadResult: {
    Arn: string;
    WebAppEndpoint: string;
    ApplicationArn?: string;
    VpcEndpointId?: string;
  };
};

const transferFamilyWebApp = resource<TransferFamilyWebAppSchema>({
  type: "aws/transfer/TransferFamilyWebApp",
  provider: "@notation/aws/resources/transfer",
  deletes: "the address of the web app and the access of its users",
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const output = { propertyType: "computed", value: v.string() } as const;

const ANOTHER =
  "Declare another web app with its own ID, move your users to it, then remove this one.";

const transferFamilyWebAppSchema = transferFamilyWebApp.defineSchema({
  WebAppId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** How users sign in, which is always IAM Identity Center. */
  IdentityProviderDetails: {
    propertyType: "param",
    presence: "required",
    value: identityProviderDetails,
  },
  /** An address of your own that leads to the web app. */
  AccessEndpoint: {
    ...optional,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  },
  WebAppUnits: { ...optional, value: webAppUnits },
  /** Puts the web app into a VPC. Without it, the web app is public. */
  EndpointDetails: { ...optional, value: endpointDetails },
  /** `FIPS` is only available in AWS GovCloud (US). */
  WebAppEndpointPolicy: {
    ...optional,
    immutable: true,
    value: v.picklist(values.WebAppEndpointPolicy),
    rejectReplace: () =>
      `AWS can't change the WebAppEndpointPolicy of a web app. ${ANOTHER}`,
  },
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
  Arn: { ...output, presence: "required", immutable: true },
  /** The address of the web app. */
  WebAppEndpoint: { ...output, presence: "required" },
  /** The application in IAM Identity Center, to assign users and groups to. */
  ApplicationArn: { ...output, presence: "optional" },
  /** The VPC endpoint of a web app in a VPC. */
  VpcEndpointId: { ...output, presence: "optional" },
} as const);

const SETTINGS = [
  "IdentityProviderDetails",
  "AccessEndpoint",
  "WebAppUnits",
  "EndpointDetails",
] as const satisfies readonly (keyof Settings)[];

type LiveWebApp = DescribeWebAppOutput["WebApp"];

const readWebApp = async (WebAppId: string): Promise<LiveWebApp> =>
  (
    await readOrMissing("TransferFamilyWebApp", () =>
      transferFamilyClient().describeWebApp({ WebAppId }),
    )
  ).WebApp;

/**
 * Untested. Replacement is disabled. A website where your users work with files
 * in Amazon S3. AWS charges for its units while it exists. Delete succeeds when
 * the web app is already gone.
 *
 * Follows the blueprint `aws/transfer/web-app` at version 1.0.0.
 */
export const TransferFamilyWebApp = transferFamilyWebAppSchema.defineOperations(
  {
    create: async ({ Tags, ...params }) => {
      const transferFamily = transferFamilyClient();
      try {
        const { WebAppId } = await transferFamily.createWebApp({
          ...params,
          Tags: tagList(Tags, "Key", "Value"),
        } as CreateWebAppInput);
        if (!WebAppId) {
          throw new Error(
            "AWS returned no WebAppId. Check the web apps in Transfer Family before you deploy again.",
          );
        }
        return { WebAppId };
      } catch (error) {
        const known = matchError(error, transferFamily.createWebApp);
        throw mapToStandardCreateError(error, { known });
      }
    },

    // WebAppEndpointPolicy is left out, because it can't change.
    read: async ({ WebAppId }, _context, params) => {
      const live = await readWebApp(WebAppId);
      const identityCenter =
        live.DescribedIdentityProviderDetails?.IdentityCenterConfig;
      return {
        WebAppId,
        ...observedSettings<Settings>(
          SETTINGS,
          liveSettings(live, params) as Settings,
          params,
        ),
        Arn: live.Arn,
        WebAppEndpoint: live.WebAppEndpoint,
        ...(identityCenter?.ApplicationArn && {
          ApplicationArn: identityCenter.ApplicationArn,
        }),
        ...(live.DescribedEndpointDetails?.Vpc?.VpcEndpointId && {
          VpcEndpointId: live.DescribedEndpointDetails.Vpc.VpcEndpointId,
        }),
        Tags: tagsOf(live),
      };
    },

    update: async ({ WebAppId }, patch, params) => {
      const live = await readWebApp(WebAppId);
      if (SETTINGS.some((name) => name in patch)) {
        const problem = fixedChange(
          liveSettings(live, params) as Settings,
          params,
        );
        if (problem) throw new Error(problem);
        const { Role } = params.IdentityProviderDetails.IdentityCenterConfig;
        const vpc = params.EndpointDetails?.Vpc;
        await change(() =>
          transferFamilyClient().updateWebApp({
            WebAppId,
            IdentityProviderDetails: { IdentityCenterConfig: { Role } },
            // It isn't known whether AWS keeps what the request leaves out.
            AccessEndpoint: params.AccessEndpoint ?? customEndpoint(live),
            WebAppUnits: params.WebAppUnits ?? live.WebAppUnits,
            EndpointDetails: vpc && {
              Vpc: {
                SubnetIds: vpc.SubnetIds,
                IpAddressType: vpc.IpAddressType,
              },
            },
          } as UpdateWebAppInput),
        );
      }
      if ("Tags" in patch) await setTags(live, params.Tags);
    },

    delete: ({ WebAppId }) =>
      remove(() => transferFamilyClient().deleteWebApp({ WebAppId })),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this TransferFamilyWebApp would change its address and remove the access of its users. ${ANOTHER}`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return (
        fixedChange(previous, desired) ?? removedSetting(previous, desired)
      );
    },
  },
);

export type TransferFamilyWebAppInstance = InstanceType<
  typeof TransferFamilyWebApp
>;

/**
 * Returns the live settings by the names of the params. AWS never returns the
 * security groups and the type of the IP addresses, so those of config count as
 * the live ones.
 */
function liveSettings(live: LiveWebApp, params: Settings | undefined) {
  const vpc = live.DescribedEndpointDetails?.Vpc;
  const { SecurityGroupIds, IpAddressType } =
    params?.EndpointDetails?.Vpc ?? {};
  return {
    IdentityProviderDetails: live.DescribedIdentityProviderDetails,
    AccessEndpoint: live.AccessEndpoint,
    WebAppUnits: live.WebAppUnits,
    EndpointDetails: vpc && {
      Vpc: {
        VpcId: vpc.VpcId,
        SubnetIds: vpc.SubnetIds,
        SecurityGroupIds,
        IpAddressType,
      },
    },
  };
}

/** The address that someone set in AWS. Without one, AWS returns its own. */
const customEndpoint = (live: LiveWebApp) =>
  live.AccessEndpoint === live.WebAppEndpoint ? undefined : live.AccessEndpoint;

const differs = (a: unknown, b: unknown): boolean =>
  !isUnknownAfterApply(a) && !isUnknownAfterApply(b) && !sameValue(a, b);

/** Why UpdateWebApp can't change the live web app into the one of config. */
function fixedChange(
  previous: Partial<Settings>,
  desired: Partial<Settings>,
): string | undefined {
  const before = previous.IdentityProviderDetails?.IdentityCenterConfig;
  const after = desired.IdentityProviderDetails?.IdentityCenterConfig;
  if (before && after && differs(before.InstanceArn, after.InstanceArn)) {
    return `AWS can't change the InstanceArn of a web app. ${ANOTHER}`;
  }
  if (isUnknownAfterApply(desired.EndpointDetails)) return undefined;
  if (!previous.EndpointDetails !== !desired.EndpointDetails) {
    return `A web app can't move into or out of a VPC. ${ANOTHER}`;
  }
  const from = previous.EndpointDetails?.Vpc;
  const to = desired.EndpointDetails?.Vpc;
  if (from && to && !isUnknownAfterApply(to)) {
    if (differs(from.VpcId, to.VpcId)) {
      return `AWS can't change the VpcId of a web app. ${ANOTHER}`;
    }
    if (differs(sorted(from.SecurityGroupIds), sorted(to.SecurityGroupIds))) {
      return "AWS takes SecurityGroupIds only when it creates a web app. Set them back, and change the security groups of the VPC endpoint in Amazon VPC, whose ID is the output VpcEndpointId.";
    }
    if (from.IpAddressType && !to.IpAddressType) {
      return 'Notation can\'t confirm that AWS removes IpAddressType. Set it to "DUALSTACK", the default.';
    }
  }
  return undefined;
}

/** Why deploy can't remove a setting that the last deploy set. */
function removedSetting(
  previous: Partial<Settings>,
  desired: Partial<Settings>,
): string | undefined {
  for (const name of ["AccessEndpoint", "WebAppUnits"] as const) {
    if (previous[name] !== undefined && desired[name] === undefined) {
      return `Notation can't confirm that AWS removes ${name} from a web app. Set it to another value${name === "AccessEndpoint" ? ", such as the output WebAppEndpoint" : ""}.`;
    }
  }
  return undefined;
}

const sorted = (ids: string[] | undefined) =>
  Array.isArray(ids) ? [...ids].sort() : ids;
