// Checking level: standard
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import {
  resource,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetPolicyOutput } from "@notation/blueprints-aws-iam";
import { tagsValue } from "src/resources/tags";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { confirmDelete, createError, readError } from "./errors";
import { decodeDocument, policyDocument } from "./policy-document";

export type IAMPolicyKey = { Arn: string };

export type IAMPolicyUpdateParams = {
  PolicyDocument: PolicyDocument;
  Tags?: Tags;
};

export type IAMPolicyCreateParams = IAMPolicyUpdateParams & {
  PolicyName: string;
  Path?: string;
  Description?: string;
};

export type IAMPolicySchema = {
  Key: IAMPolicyKey;
  CreateParams: IAMPolicyCreateParams;
  UpdateParams: IAMPolicyUpdateParams;
  ReadResult: { PolicyId: string; DefaultVersionId: string };
};

const iamPolicy = resource<IAMPolicySchema>({
  type: "aws/iam/IAMPolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  // Only a new name replaces a policy, so both can exist.
  replaceCreatesFirst: true,
  readLagsCreate: true,
});

const fixed = (field: string) => () =>
  `IAM can't change the ${field} of a policy, and a replacement would detach the policy from its users, groups and roles. Declare a policy with another ID and name instead, and move them to it.`;

const iamPolicySchema = iamPolicy.defineSchema({
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name, which is unique in the account whatever its letter case. */
  PolicyName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  Path: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(512),
      v.regex(
        /^((\/[A-Za-z0-9.,+@=_-]+)*)\/$/,
        "Expected a path that starts and ends with / and has only letters, digits and / . , + @ = _ -",
      ),
    ),
    default: "/",
    rejectReplace: fixed("path"),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.maxLength(1_000)),
    default: "",
    rejectReplace: fixed("description"),
  },
  /** What the policy allows and denies. */
  PolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(6_144),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  PolicyId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The version that is in effect. Each change of the document makes one. */
  DefaultVersionId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * A customer managed IAM policy. Create fails when a policy has the name, and
 * deploy doesn't take it over. IAM can't edit a document, so an update makes
 * a new default version and deletes the version that was the default before.
 * It never deletes another version. IAM refuses to delete a policy that is
 * attached or has other versions.
 *
 * Follows the blueprints `aws/iam/policy` at version 1.0.0 and
 * `aws/iam/policy-version` at version 1.0.0.
 */
export const IAMPolicy = iamPolicySchema.defineOperations({
  create: async (params) => {
    try {
      const { Policy } = await iamClient().createPolicy({
        PolicyName: params.PolicyName,
        Path: params.Path,
        Description: params.Description,
        PolicyDocument: JSON.stringify(params.PolicyDocument),
        Tags: tagList(params.Tags, "Key", "Value"),
      });
      return { Arn: Policy.Arn };
    } catch (error) {
      throw createError(error);
    }
  },

  // The name, path and description are left out, because they can't change.
  read: async ({ Arn }) => {
    const policy = await getPolicy(Arn);
    return {
      Arn,
      PolicyId: policy.PolicyId,
      DefaultVersionId: policy.DefaultVersionId,
      PolicyDocument: await getDocument(Arn, policy.DefaultVersionId),
      Tags: tagsOfList(policy.Tags, "Key", "Value"),
    };
  },

  update: async ({ Arn }, patch, params, _state, context) => {
    if ("PolicyDocument" in patch) {
      await replaceDocument(Arn, params.PolicyDocument, context);
    }
    if ("Tags" in patch) {
      const { Tags } = await getPolicy(Arn);
      const iam = iamClient();
      try {
        await replaceTags(tagsOfList(Tags, "Key", "Value"), params.Tags ?? {}, {
          untag: (TagKeys) => iam.untagPolicy({ PolicyArn: Arn, TagKeys }),
          tag: (tags) =>
            iam.tagPolicy({
              PolicyArn: Arn,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }
  },

  delete: ({ Arn }) =>
    confirmDelete(
      iamClient().deletePolicy({ PolicyArn: Arn }),
      "Detach the policy from all users, groups and roles, and delete all its versions except the default, then try again.",
    ),
});

export type IAMPolicyInstance = InstanceType<typeof IAMPolicy>;

async function getPolicy(
  PolicyArn: string,
): Promise<GetPolicyOutput["Policy"] & { DefaultVersionId: string }> {
  try {
    const { Policy } = await iamClient().getPolicy({ PolicyArn });
    const { DefaultVersionId } = Policy;
    if (!DefaultVersionId) {
      throw new Error(`IAM returned no default version of ${PolicyArn}`);
    }
    return { ...Policy, DefaultVersionId };
  } catch (error) {
    throw readError("IAMPolicy", error);
  }
}

async function getDocument(
  PolicyArn: string,
  VersionId: string,
): Promise<PolicyDocument> {
  try {
    const { PolicyVersion } = await iamClient().getPolicyVersion({
      PolicyArn,
      VersionId,
    });
    return decodeDocument(PolicyVersion.Document);
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") {
      // The policy exists, so deploy must not create it again. Another update
      // can have deleted the version since.
      throw new ResourceOperationPendingError(
        `Waiting for IAM to return version ${VersionId} of ${PolicyArn}`,
        { retryAfterMs: 2_000, cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * Makes `wanted` the default version, then deletes the version before it. The
 * context of a repeated attempt names the version that is left to delete, so
 * that no attempt makes a second new version.
 */
async function replaceDocument(
  PolicyArn: string,
  wanted: PolicyDocument,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const iam = iamClient();
  let replaced = context?.replacedVersion as string | undefined;
  if (!replaced) {
    replaced = (await getPolicy(PolicyArn)).DefaultVersionId;
    // An earlier update can have been interrupted after it made the version.
    if (isDeepStrictEqual(await getDocument(PolicyArn, replaced), wanted)) {
      return;
    }
    try {
      await iam.createPolicyVersion({
        PolicyArn,
        PolicyDocument: JSON.stringify(wanted),
        SetAsDefault: true,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  }
  try {
    await iam.deletePolicyVersion({ PolicyArn, VersionId: replaced });
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    // IAM refuses this while it still sees the version as the default.
    if (
      known?.kind === "retry" ||
      known?.kind === "refused" ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw new ResourceOperationPendingError(
        `Waiting to delete version ${replaced} of ${PolicyArn}`,
        {
          retryAfterMs: 2_000,
          cause: error,
          callbackContext: { replacedVersion: replaced },
        },
      );
    }
    throw error;
  }
}
