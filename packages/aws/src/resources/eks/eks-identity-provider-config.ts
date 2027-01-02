// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeIdentityProviderConfigOutput } from "@notation/blueprints-aws-eks";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { eksClient } from "./client";
import { busyCreate, deletePart, updateFailure, writeTags } from "./shared";

export type EKSIdentityProviderConfigKey = {
  ClusterName: string;
  IdentityProviderConfigName: string;
};

export type EKSIdentityProviderConfigUpdateParams = { Tags?: Tags };

export type EKSIdentityProviderConfigCreateParams =
  EKSIdentityProviderConfigKey &
    EKSIdentityProviderConfigUpdateParams & {
      IssuerUrl: string;
      ClientId: string;
      UsernameClaim?: string;
      UsernamePrefix?: string;
      GroupsClaim?: string;
      GroupsPrefix?: string;
      RequiredClaims?: Record<string, string>;
    };

export type EKSIdentityProviderConfigSchema = {
  Key: EKSIdentityProviderConfigKey;
  CreateParams: EKSIdentityProviderConfigCreateParams;
  UpdateParams: EKSIdentityProviderConfigUpdateParams;
  ReadResult: { IdentityProviderConfigArn: string };
};

const eksIdentityProviderConfig = resource<EKSIdentityProviderConfigSchema>({
  type: "aws/eks/EKSIdentityProviderConfig",
  provider: "@notation/aws/resources/eks",
  deletes: "access of the people who sign in with this provider",
  requireCreateResult: true,
  untested: true,
});

const text = v.pipe(v.string(), v.minLength(1));

const fixedParam = (name: string) => () =>
  `EKS can't change ${name} of an identity provider. Set ${name} back. To change it, remove this resource and deploy, then declare it again with the new settings. Nobody can sign in with the provider in between.`;

const fixed = <const Name extends string, Value>(
  name: Name,
  value: v.GenericSchema<Value>,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: fixedParam(name),
  }) as const;

const eksIdentityProviderConfigSchema = eksIdentityProviderConfig.defineSchema({
  ClusterName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: text,
    rejectReplace: fixedParam("ClusterName"),
  },
  IdentityProviderConfigName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: text,
    rejectReplace: fixedParam("IdentityProviderConfigName"),
  },
  /** The public HTTPS address of the OIDC provider, without a query. */
  IssuerUrl: {
    ...fixed(
      "IssuerUrl",
      v.pipe(
        v.string(),
        v.regex(
          /^https:\/\/[^\s?#]+$/,
          "Expected an https address without a query",
        ),
      ),
    ),
    presence: "required",
  },
  /** The client ID that a token must be made for, also called its audience. */
  ClientId: { ...fixed("ClientId", text), presence: "required" },
  /** The claim of the token that has the user name. */
  UsernameClaim: fixed("UsernameClaim", text),
  /** The text that Kubernetes puts before each user name. */
  UsernamePrefix: fixed("UsernamePrefix", text),
  /** The claim of the token that has the groups. */
  GroupsClaim: fixed("GroupsClaim", text),
  /** The text that Kubernetes puts before each group. */
  GroupsPrefix: fixed("GroupsPrefix", text),
  /** The claims that a token must have, with their values. */
  RequiredClaims: fixed("RequiredClaims", v.record(text, v.string())),
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  IdentityProviderConfigArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. Lets people sign in to a cluster with an
 * OpenID Connect provider. Create fails when the cluster has a provider with
 * the name, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/eks/identity-provider-config` at version 1.0.0.
 */
export const EKSIdentityProviderConfig =
  eksIdentityProviderConfigSchema.defineOperations({
    create: async (params) => {
      const { ClusterName, IdentityProviderConfigName } = params;
      if (await findConfig(params)) {
        throw new Error(
          `Refusing to take over an existing identity provider named ${IdentityProviderConfigName} of the cluster ${ClusterName}. Choose another name, or disassociate the provider in EKS if it is yours.`,
        );
      }
      const eks = eksClient();
      try {
        const { update } = await eks.associateIdentityProviderConfig({
          clusterName: ClusterName,
          oidc: {
            identityProviderConfigName: IdentityProviderConfigName,
            issuerUrl: params.IssuerUrl,
            clientId: params.ClientId,
            usernameClaim: params.UsernameClaim,
            usernamePrefix: params.UsernamePrefix,
            groupsClaim: params.GroupsClaim,
            groupsPrefix: params.GroupsPrefix,
            requiredClaims: params.RequiredClaims,
          },
          tags: tagMap(params.Tags),
        });
        if (update?.id) associations.set(idOf(params), update.id);
      } catch (error) {
        const known = matchError(error, eks.associateIdentityProviderConfig);
        // The cluster makes one update at a time.
        if (known?.code === "ResourceInUseException") {
          throw busyCreate(
            `the identity provider ${IdentityProviderConfigName}`,
            error,
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // The params that can't change are left out. The read waits for a new
    // provider, and not the create, so that a deploy that stops meanwhile
    // has already recorded it.
    read: async (key, context) => {
      const live = await findConfig(key);
      if (live?.status !== "ACTIVE") {
        const running = await checkAssociation(key);
        if (!live && !running) {
          throw new ResourceNotFoundError(
            "EKSIdentityProviderConfig was not found",
          );
        }
        throw waiting(
          `${nameOf(key)}, which is ${live?.status ?? "CREATING"}`,
          context,
        );
      }
      associations.delete(idOf(key));
      return {
        ClusterName: key.ClusterName,
        IdentityProviderConfigName: key.IdentityProviderConfigName,
        IdentityProviderConfigArn: live.identityProviderConfigArn,
        Tags: tagsOfMap(live.tags),
      };
    },

    update: async (key, patch, params) => {
      if (!("Tags" in patch)) return;
      const live = await findConfig(key);
      if (!live) {
        throw new ResourceNotFoundError(
          "EKSIdentityProviderConfig was not found",
        );
      }
      await writeTags(live.identityProviderConfigArn, live.tags, params.Tags);
    },

    delete: async (key, _state, context) =>
      deletePart(nameOf(key), context, {
        read: async () => await findConfig(key),
        changing: ["CREATING"],
        remove: async () => {
          const { update } =
            await eksClient().disassociateIdentityProviderConfig({
              clusterName: key.ClusterName,
              identityProviderConfig: {
                name: key.IdentityProviderConfigName,
                type: "oidc",
              },
            });
          return update?.id;
        },
        checkRemoval: async (updateId) => {
          const failure = await updateFailure(
            { name: key.ClusterName },
            updateId,
          );
          if (failure && failure !== "running") {
            throw new Error(
              `EKS didn't remove ${nameOf(key)}. ${failure} Fix the cause, then try again.`,
            );
          }
        },
      }),
  });

export type EKSIdentityProviderConfigInstance = InstanceType<
  typeof EKSIdentityProviderConfig
>;

type LiveConfig =
  DescribeIdentityProviderConfigOutput["identityProviderConfig"]["oidc"];

/**
 * The updates that add the providers of this run. EKS gives the reason of a
 * failure only there. Another run waits without the reason.
 */
const associations = new Map<string, string>();

const idOf = (key: EKSIdentityProviderConfigKey) =>
  JSON.stringify([key.ClusterName, key.IdentityProviderConfigName]);

const nameOf = (key: EKSIdentityProviderConfigKey) =>
  `the identity provider ${key.IdentityProviderConfigName} of the cluster ${key.ClusterName}`;

async function findConfig(
  key: EKSIdentityProviderConfigKey,
): Promise<LiveConfig | undefined> {
  const eks = eksClient();
  try {
    const { identityProviderConfig } = await eks.describeIdentityProviderConfig(
      {
        clusterName: key.ClusterName,
        identityProviderConfig: {
          name: key.IdentityProviderConfigName,
          type: "oidc",
        },
      },
    );
    return identityProviderConfig.oidc;
  } catch (error) {
    const known = matchError(error, eks.describeIdentityProviderConfig);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns whether EKS still adds the provider for this run, and throws if it
 * failed to.
 */
async function checkAssociation(
  key: EKSIdentityProviderConfigKey,
): Promise<boolean> {
  const updateId = associations.get(idOf(key));
  if (updateId === undefined) return false;
  const failure = await updateFailure({ name: key.ClusterName }, updateId);
  if (failure === "running") return true;
  associations.delete(idOf(key));
  if (failure === undefined) return false;
  throw new Error(
    `EKS didn't add ${nameOf(key)}. ${failure} Fix the cause, then deploy again.`,
  );
}
