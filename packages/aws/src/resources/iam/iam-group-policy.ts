// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import { confirmDelete, createError, readError } from "./errors";
import { IAMGroup } from "./iam-group";
import { decodeDocument, policyDocument } from "./policy-document";

export type IAMGroupPolicyKey = { GroupName: string; PolicyName: string };

export type IAMGroupPolicyUpdateParams = { PolicyDocument: PolicyDocument };

export type IAMGroupPolicySchema = {
  Key: IAMGroupPolicyKey;
  CreateParams: IAMGroupPolicyKey & IAMGroupPolicyUpdateParams;
  UpdateParams: IAMGroupPolicyUpdateParams;
  ReadResult: {};
};

const iamGroupPolicy = resource<IAMGroupPolicySchema>({
  type: "aws/iam/IAMGroupPolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  requireCreateResult: true,
  // Only a new name or group replaces a policy, so both can exist.
  replaceCreatesFirst: true,
  readLagsCreate: true,
  // IAM refuses to delete a group that has an inline policy.
  blocksDeleteOf: [IAMGroup.type],
});

const name = v.pipe(
  v.string(),
  v.regex(
    /^[\w+=,.@-]{1,128}$/,
    "Expected 1 to 128 letters, digits and _ + = , . @ -",
  ),
);

const iamGroupPolicySchema = iamGroupPolicy.defineSchema({
  GroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: name,
  },
  PolicyName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: name,
  },
  /**
   * What the users of the group can do. The limit of 5,120 characters is for
   * all inline policies of the group together.
   */
  PolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(5_120),
  },
} as const);

/**
 * A policy that is part of an IAM group. Create fails when the group has a
 * policy with the name, and deploy doesn't take it over. Delete succeeds when
 * the policy or the group is already gone.
 *
 * Follows the blueprint `aws/iam/group-policy` at version 1.0.0.
 */
export const IAMGroupPolicy = iamGroupPolicySchema.defineOperations({
  // IAM has no conditional write for an inline policy. A policy that someone
  // writes between the read and the put is lost.
  create: async (params) => {
    const { GroupName, PolicyName } = params;
    if (await getDocument({ GroupName, PolicyName })) {
      throw new Error(
        `The IAM group ${GroupName} already has an inline policy named ${PolicyName}, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted, it may have made the policy. Delete it and deploy again only if it is yours.`,
      );
    }
    try {
      await putPolicy(params);
    } catch (error) {
      throw createError(error);
    }
  },

  read: async (key) => {
    const PolicyDocument = await getDocument(key);
    if (!PolicyDocument) {
      throw new ResourceNotFoundError("IAMGroupPolicy was not found");
    }
    return { ...key, PolicyDocument };
  },

  update: async (key, _patch, { PolicyDocument }) => {
    try {
      await putPolicy({ ...key, PolicyDocument });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: ({ GroupName, PolicyName }) =>
    confirmDelete(
      iamClient().deleteGroupPolicy({ GroupName, PolicyName }),
      "Check the group in IAM, then try again.",
    ),
});

export type IAMGroupPolicyInstance = InstanceType<typeof IAMGroupPolicy>;

const putPolicy = ({
  GroupName,
  PolicyName,
  PolicyDocument,
}: IAMGroupPolicySchema["CreateParams"]) =>
  iamClient().putGroupPolicy({
    GroupName,
    PolicyName,
    PolicyDocument: JSON.stringify(PolicyDocument),
  });

/** Returns undefined when the group has no such policy, or doesn't exist. */
async function getDocument({
  GroupName,
  PolicyName,
}: IAMGroupPolicyKey): Promise<PolicyDocument | undefined> {
  try {
    const output = await iamClient().getGroupPolicy({ GroupName, PolicyName });
    return decodeDocument(output.PolicyDocument);
  } catch (error) {
    const mapped = readError("IAMGroupPolicy", error);
    if (ResourceNotFoundError.is(mapped)) return undefined;
    throw mapped;
  }
}
