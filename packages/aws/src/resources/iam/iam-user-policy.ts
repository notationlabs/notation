// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import { confirmDelete } from "./errors";
import { IAMUser } from "./iam-user";
import { createInlinePolicy, inlineDocument } from "./inline-policy";
import { policyDocument } from "./policy-document";

export type IAMUserPolicyKey = { UserName: string; PolicyName: string };

export type IAMUserPolicyUpdateParams = { PolicyDocument: PolicyDocument };

export type IAMUserPolicySchema = {
  Key: IAMUserPolicyKey;
  CreateParams: IAMUserPolicyKey & IAMUserPolicyUpdateParams;
  UpdateParams: IAMUserPolicyUpdateParams;
  ReadResult: {};
};

const iamUserPolicy = resource<IAMUserPolicySchema>({
  type: "aws/iam/IAMUserPolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  // PutUserPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // Only a new name or user replaces a policy, so both can exist, and the user
  // never loses its permissions in between.
  replaceCreatesFirst: true,
  readLagsCreate: true,
  // IAM refuses to delete a user that has an inline policy.
  blocksDeleteOf: [IAMUser.type],
});

const iamUserPolicySchema = iamUserPolicy.defineSchema({
  UserName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected the name of the user, not its ARN: 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  PolicyName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  /**
   * What the user can do. The limit of 2,048 characters is for all inline
   * policies of the user together.
   */
  PolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(2_048),
  },
} as const);

/**
 * A policy that is part of one IAM user. Create fails when the user has a
 * policy with the name, and deploy doesn't take it over. Delete succeeds when
 * the policy or the user is already gone.
 *
 * Follows the blueprint `aws/iam/user-policy` at version 1.0.0.
 */
export const IAMUserPolicy = iamUserPolicySchema.defineOperations({
  create: (params) =>
    createInlinePolicy({
      owner: `user ${params.UserName}`,
      PolicyName: params.PolicyName,
      read: () => getDocument(params),
      put: () => putPolicy(params),
    }),

  read: async (key) => {
    const PolicyDocument = await getDocument(key);
    if (!PolicyDocument) {
      throw new ResourceNotFoundError("IAMUserPolicy was not found");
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

  delete: ({ UserName, PolicyName }) =>
    confirmDelete(
      iamClient().deleteUserPolicy({ UserName, PolicyName }),
      "Check the user in IAM, then try again.",
    ),
});

export type IAMUserPolicyInstance = InstanceType<typeof IAMUserPolicy>;

const getDocument = ({ UserName, PolicyName }: IAMUserPolicyKey) =>
  inlineDocument(
    "IAMUserPolicy",
    iamClient().getUserPolicy({ UserName, PolicyName }),
  );

const putPolicy = ({
  UserName,
  PolicyName,
  PolicyDocument,
}: IAMUserPolicySchema["CreateParams"]) =>
  iamClient().putUserPolicy({
    UserName,
    PolicyName,
    PolicyDocument: JSON.stringify(PolicyDocument),
  });
