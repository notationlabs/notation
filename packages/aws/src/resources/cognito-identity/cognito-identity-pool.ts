// Checking level: standard
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import { awsPartition } from "@notation/utils";
import type { DescribeIdentityPoolOutput } from "@notation/blueprints-aws-cognito-identity";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { region } from "src/resources/config";
import { getAwsAccountId } from "src/resources/context";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";
import { cognitoIdentityClient } from "./client";

const cognitoIdentityProvider = v.strictObject({
  /** Such as `cognito-idp.eu-west-1.amazonaws.com/eu-west-1_abc123`. */
  ProviderName: v.string(),
  /** The app client of the user pool. */
  ClientId: v.string(),
  /** Whether Cognito first asks the user pool if the user is signed out. */
  ServerSideTokenCheck: v.optional(v.boolean()),
});

const arns = v.array(v.string());

export type CognitoIdentityPoolSettings = {
  AllowClassicFlow?: boolean;
  SupportedLoginProviders?: Record<string, string>;
  DeveloperProviderName?: string;
  OpenIdConnectProviderARNs?: string[];
  CognitoIdentityProviders?: v.InferOutput<typeof cognitoIdentityProvider>[];
  SamlProviderARNs?: string[];
};

export type CognitoIdentityPoolParams = CognitoIdentityPoolSettings & {
  IdentityPoolName: string;
  AllowUnauthenticatedIdentities: boolean;
  Tags?: Tags;
};

export type CognitoIdentityPoolSchema = {
  Key: { IdentityPoolId: string };
  CreateParams: CognitoIdentityPoolParams;
  UpdateParams: CognitoIdentityPoolParams;
  ReadResult: {};
};

const cognitoIdentityPool = resource<CognitoIdentityPoolSchema>({
  type: "aws/cognito-identity/CognitoIdentityPool",
  provider: "@notation/aws/resources/cognito-identity",
  deletes: "app users' identities and their stored data",
});

const cognitoIdentityPoolSchema = cognitoIdentityPool.defineSchema({
  IdentityPoolId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Cognito allows several identity pools with the same name. */
  IdentityPoolName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w\s+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits, spaces and _ + = , . @ -",
      ),
    ),
  },
  /** Whether guests get an identity without a sign-in. */
  AllowUnauthenticatedIdentities: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** Whether an app can use the older flow, which calls AWS STS itself. */
  AllowClassicFlow: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The ID of your app at each public provider, such as `graph.facebook.com`. */
  SupportedLoginProviders: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.record(v.string(), v.string()), v.maxEntries(10)),
  },
  /**
   * The name under which your own backend signs users in. Cognito can't change
   * or remove it later.
   */
  DeveloperProviderName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w._-]{1,128}$/,
        "Expected 1 to 128 letters, digits and . _ -",
      ),
    ),
  },
  /** The OpenID Connect providers in IAM. */
  OpenIdConnectProviderARNs: {
    propertyType: "param",
    presence: "optional",
    value: arns,
  },
  /** The user pools and their app clients. */
  CognitoIdentityProviders: {
    propertyType: "param",
    presence: "optional",
    value: v.array(cognitoIdentityProvider),
  },
  /** The SAML providers in IAM. */
  SamlProviderARNs: {
    propertyType: "param",
    presence: "optional",
    value: arns,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const);

const SETTINGS = [
  "AllowClassicFlow",
  "SupportedLoginProviders",
  "DeveloperProviderName",
  "OpenIdConnectProviderARNs",
  "CognitoIdentityProviders",
  "SamlProviderARNs",
] as const;

const fixedDeveloperName = (name: string) =>
  `Cognito can't change or remove the DeveloperProviderName of an identity pool. Set it back to ${name}, or declare another identity pool with its own ID.`;

/**
 * An identity pool, which gives the users of an app temporary AWS credentials.
 * Cognito assigns the ID, and deploy never takes over a pool that it didn't
 * create. Delete succeeds when the pool is already gone.
 *
 * Follows the blueprint `aws/cognito-identity/identity-pool` at version 1.0.0.
 */
export const CognitoIdentityPool = cognitoIdentityPoolSchema.defineOperations({
  create: async ({ Tags, ...params }) => {
    try {
      const { IdentityPoolId } =
        await cognitoIdentityClient().createIdentityPool({
          ...params,
          IdentityPoolTags: tagMap(Tags),
        });
      if (!IdentityPoolId) {
        throw new Error(
          "Create did not return IdentityPoolId. Check the identity pools of the account before you deploy again.",
        );
      }
      return { IdentityPoolId };
    } catch (error) {
      throw createError(error);
    }
  },

  read: async ({ IdentityPoolId }, _context, params) => {
    const live = await describe(IdentityPoolId);
    return {
      IdentityPoolId,
      IdentityPoolName: live.IdentityPoolName,
      AllowUnauthenticatedIdentities: live.AllowUnauthenticatedIdentities,
      ...observedSettings<CognitoIdentityPoolSettings>(
        SETTINGS,
        live as CognitoIdentityPoolSettings,
        params,
      ),
      // The whole map, because another entry lets other users in.
      ...(params?.SupportedLoginProviders && {
        SupportedLoginProviders: live.SupportedLoginProviders ?? {},
      }),
      Tags: tagsOfMap(live.IdentityPoolTags),
    };
  },

  // An update resets most settings that it leaves out, so each one that has a
  // value is sent, and the tags too, because AWS documents the same for them. In a
  // test account an update ignored the tags, so they also have their own calls.
  update: async ({ IdentityPoolId }, patch, params) => {
    const cognito = cognitoIdentityClient();
    const live = await describe(IdentityPoolId);
    const name = live.DeveloperProviderName;
    if (name && name !== (params.DeveloperProviderName ?? name)) {
      throw new Error(fixedDeveloperName(name));
    }
    try {
      if (Object.keys(patch).some((param) => param !== "Tags")) {
        const settings = settingsToSend<CognitoIdentityPoolSettings>(
          SETTINGS,
          live as CognitoIdentityPoolSettings,
          patch,
          params,
        );
        await cognito.updateIdentityPool({
          ...settings,
          // Cognito keeps these two when an update leaves them out.
          AllowClassicFlow:
            settings.AllowClassicFlow ??
            ("AllowClassicFlow" in patch ? false : undefined),
          DeveloperProviderName: settings.DeveloperProviderName ?? name,
          CognitoIdentityProviders: withTokenChecks(
            settings.CognitoIdentityProviders,
            live,
          ),
          IdentityPoolId,
          IdentityPoolName: params.IdentityPoolName,
          AllowUnauthenticatedIdentities: params.AllowUnauthenticatedIdentities,
          IdentityPoolTags: tagMap(params.Tags),
        });
      }
      if ("Tags" in patch) {
        const ResourceArn = await identityPoolArn(IdentityPoolId);
        await replaceTags(tagsOfMap(live.IdentityPoolTags), params.Tags ?? {}, {
          untag: (TagKeys) => cognito.untagResource({ ResourceArn, TagKeys }),
          tag: (tags) => cognito.tagResource({ ResourceArn, Tags: tags }),
        });
      }
    } catch (error) {
      throw callError(error);
    }
  },

  delete: async ({ IdentityPoolId }) => {
    try {
      await cognitoIdentityClient().deleteIdentityPool({ IdentityPoolId });
    } catch (error) {
      if (isNotFound(error)) return;
      throw callError(error);
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this CognitoIdentityPool permanently deletes the identities of its users and their stored data.";
    }
    const name = previous.DeveloperProviderName;
    if (!desired || !name) return undefined;
    return isUnknownAfterApply(desired.DeveloperProviderName) ||
      desired.DeveloperProviderName === name
      ? undefined
      : fixedDeveloperName(name);
  },
});

export type CognitoIdentityPoolInstance = InstanceType<
  typeof CognitoIdentityPool
>;

/**
 * Adds the live ServerSideTokenCheck to each entry that doesn't set it. An
 * update would turn the check off without a word in the plan.
 */
const withTokenChecks = (
  providers: CognitoIdentityPoolSettings["CognitoIdentityProviders"],
  live: DescribeIdentityPoolOutput,
) =>
  providers?.map((provider) => ({
    ...provider,
    ServerSideTokenCheck:
      provider.ServerSideTokenCheck ??
      live.CognitoIdentityProviders?.find(
        ({ ProviderName, ClientId }) =>
          ProviderName === provider.ProviderName &&
          ClientId === provider.ClientId,
      )?.ServerSideTokenCheck,
  }));

const identityPoolArn = async (IdentityPoolId: string) =>
  `arn:${awsPartition(region())}:cognito-identity:${region()}:${await getAwsAccountId()}:identitypool/${IdentityPoolId}`;

async function describe(
  IdentityPoolId: string,
): Promise<DescribeIdentityPoolOutput> {
  try {
    return await cognitoIdentityClient().describeIdentityPool({
      IdentityPoolId,
    });
  } catch (error) {
    throw readError(error, "CognitoIdentityPool");
  }
}
