// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeUserPoolDomainOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";

const values = (
  await optionalPackage(
    "cognito-identity-provider",
    () =>
      import("@notation/blueprints-aws-cognito-identity-provider/user-pool-domain"),
  )
).values;

const customDomainConfig = v.strictObject({
  /** A certificate in us-east-1. */
  CertificateArn: v.string(),
  SecurityPolicy: v.optional(
    v.picklist(values["CustomDomainConfig.SecurityPolicy"]),
  ),
});

const routing = v.strictObject({
  Failover: v.strictObject({
    SecondaryRegion: v.string(),
    PrimaryRoute53HealthCheckId: v.string(),
  }),
});

export type CognitoUserPoolDomainSettings = {
  ManagedLoginVersion?: number;
  CustomDomainConfig?: v.InferOutput<typeof customDomainConfig>;
  Routing?: v.InferOutput<typeof routing>;
};

export type CognitoUserPoolDomainSchema = {
  Key: { Domain: string };
  CreateParams: {
    Domain: string;
    UserPoolId: string;
  } & CognitoUserPoolDomainSettings;
  UpdateParams: CognitoUserPoolDomainSettings;
  ReadResult: { CloudFrontDistribution?: string };
};

const cognitoUserPoolDomain = resource<CognitoUserPoolDomainSchema>({
  type: "aws/cognito-identity-provider/CognitoUserPoolDomain",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: false,
  requireCreateResult: true,
  blocksDeleteOf: [CognitoUserPool.type],
});

const cognitoUserPoolDomainSchema = cognitoUserPoolDomain.defineSchema({
  /** A prefix for Cognito's own domain, or a whole domain of yours. */
  Domain: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/,
        "Expected lowercase letters, digits and hyphens, with a dot between the parts of a custom domain",
      ),
    ),
  },
  UserPoolId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** 1 is the classic hosted UI, and 2 is managed login. */
  ManagedLoginVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist([1, 2]),
  },
  /** Required for a domain of yours. Leave it out for a prefix. */
  CustomDomainConfig: {
    propertyType: "param",
    presence: "optional",
    value: customDomainConfig,
  },
  Routing: { propertyType: "param", presence: "optional", value: routing },
  /** The name that the DNS record of a custom domain points to. */
  CloudFrontDistribution: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const SETTINGS = [
  "ManagedLoginVersion",
  "CustomDomainConfig",
  "Routing",
] as const;

/**
 * The domain of the sign-in pages and the OAuth endpoints of a user pool. Create
 * fails when the domain exists, and deploy doesn't take it over. Deploy waits
 * until the domain is active, and after a delete until it is gone.
 *
 * Follows the blueprint `aws/cognito-identity-provider/user-pool-domain` at version 1.0.0.
 */
export const CognitoUserPoolDomain =
  cognitoUserPoolDomainSchema.defineOperations({
    // Cognito refuses a domain that is taken, but only as an invalid parameter.
    create: async (params) => {
      if (await find(params.Domain)) {
        throw new Error(
          `The Cognito domain ${params.Domain} already exists, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another domain, or delete it in Cognito and deploy again if no app needs it.`,
        );
      }
      try {
        await cognitoIdentityProviderClient().createUserPoolDomain({
          Domain: params.Domain,
          UserPoolId: params.UserPoolId,
          ManagedLoginVersion: params.ManagedLoginVersion,
          CustomDomainConfig: params.CustomDomainConfig,
          Routing: params.Routing,
        });
      } catch (error) {
        throw createError(error);
      }
    },

    // UserPoolId is left out, because a difference in it would replace the
    // domain.
    read: async ({ Domain }, context, params) => {
      const live = await describe(Domain);
      checkStatus(live, context);
      return {
        Domain,
        CloudFrontDistribution: live.CloudFrontDistribution || undefined,
        ...observedSettings<CognitoUserPoolDomainSettings>(
          SETTINGS,
          live as CognitoUserPoolDomainSettings,
          params,
        ),
      };
    },

    // An update keeps the ManagedLoginVersion that it leaves out. The blueprint
    // doesn't say so of the other fields, so each one that has a value is sent.
    update: ({ Domain }, patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await describe(Domain);
        checkStatus(live, context);
        if (context?.updated) return;
        try {
          await cognitoIdentityProviderClient().updateUserPoolDomain({
            ...settingsToSend<CognitoUserPoolDomainSettings>(
              SETTINGS,
              live as CognitoUserPoolDomainSettings,
              patch,
              params,
            ),
            Domain,
            UserPoolId: params.UserPoolId,
          });
        } catch (error) {
          throw callError(error);
        }
        throw waiting(`the domain ${Domain}`, context, { updated: true });
      }),

    delete: ({ Domain }, state, context) =>
      keepContext(context, async () => {
        const live = await find(Domain);
        if (!live) return;
        if (!context?.deleted && live.Status !== "DELETING") {
          try {
            await cognitoIdentityProviderClient().deleteUserPoolDomain({
              Domain,
              UserPoolId: state.UserPoolId,
            });
          } catch (error) {
            if (isNotFound(error)) return;
            throw callError(error);
          }
        }
        throw waiting(`the domain ${Domain} to be deleted`, context, {
          deleted: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this CognitoUserPoolDomain deletes the domain, so its sign-in pages and OAuth endpoints stop working.";
      }
      if (!desired) return undefined;
      const removed = SETTINGS.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      );
      return removed
        ? `Cognito can keep the ${removed} of a domain when an update leaves it out. Set ${removed} back or to another value.`
        : undefined;
    },
  });

export type CognitoUserPoolDomainInstance = InstanceType<
  typeof CognitoUserPoolDomain
>;

type LiveDomain = DescribeUserPoolDomainOutput["DomainDescription"];

const checkStatus = (
  live: LiveDomain,
  context: ResourceOperationContext | undefined,
) =>
  checkState(
    `the domain ${live.Domain}`,
    live.Status,
    { changing: ["CREATING", "UPDATING", "DELETING"], failed: ["FAILED"] },
    context,
  );

/** Returns undefined when the domain doesn't exist. */
async function find(Domain: string): Promise<LiveDomain | undefined> {
  try {
    return await describe(Domain);
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

async function describe(Domain: string): Promise<LiveDomain> {
  let live: Partial<LiveDomain> | undefined;
  try {
    ({ DomainDescription: live } =
      await cognitoIdentityProviderClient().describeUserPoolDomain({ Domain }));
  } catch (error) {
    throw readError(error, "CognitoUserPoolDomain");
  }
  // An answer without the domain describes no domain.
  if (!live?.Domain) {
    throw new ResourceNotFoundError("CognitoUserPoolDomain was not found");
  }
  return live as LiveDomain;
}
