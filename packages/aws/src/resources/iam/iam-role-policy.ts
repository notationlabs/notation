// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import { confirmDelete } from "./errors";
import { IAMRole } from "./iam-role";
import { createInlinePolicy, inlineDocument } from "./inline-policy";
import { policyDocument } from "./policy-document";

export type IAMRolePolicyKey = { RoleName: string; PolicyName: string };

export type IAMRolePolicyUpdateParams = { PolicyDocument: PolicyDocument };

export type IAMRolePolicySchema = {
  Key: IAMRolePolicyKey;
  CreateParams: IAMRolePolicyKey & IAMRolePolicyUpdateParams;
  UpdateParams: IAMRolePolicyUpdateParams;
  ReadResult: {};
};

const iamRolePolicy = resource<IAMRolePolicySchema>({
  type: "aws/iam/IAMRolePolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  // PutRolePolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // Only a new name or role replaces a policy, so both can exist, and the role
  // never loses its permissions in between.
  replaceCreatesFirst: true,
  readLagsCreate: true,
  // IAM refuses to delete a role that has an inline policy.
  blocksDeleteOf: [IAMRole.type, LambdaIamRole.type],
});

const iamRolePolicySchema = iamRolePolicy.defineSchema({
  RoleName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,64}$/,
        "Expected the name of the role, not its ARN: 1 to 64 letters, digits and _ + = , . @ -",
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
   * What the role can do. The limit of 10,240 characters is for all inline
   * policies of the role together.
   */
  PolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(10_240),
  },
} as const);

/**
 * A policy that is part of one IAM role. Create fails when the role has a
 * policy with the name, and deploy doesn't take it over. Delete succeeds when
 * the policy or the role is already gone.
 *
 * Follows the blueprint `aws/iam/role-policy` at version 2.2.1.
 */
export const IAMRolePolicy = iamRolePolicySchema.defineOperations({
  create: (params) =>
    createInlinePolicy({
      owner: `role ${params.RoleName}`,
      PolicyName: params.PolicyName,
      read: () => getDocument(params),
      put: () => putPolicy(params),
    }),

  read: async (key) => {
    const PolicyDocument = await getDocument(key);
    if (!PolicyDocument) {
      throw new ResourceNotFoundError("IAMRolePolicy was not found");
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

  delete: ({ RoleName, PolicyName }) =>
    confirmDelete(
      iamClient().deleteRolePolicy({ RoleName, PolicyName }),
      "Check the role in IAM, then try again.",
    ),
});

export type IAMRolePolicyInstance = InstanceType<typeof IAMRolePolicy>;

const getDocument = ({ RoleName, PolicyName }: IAMRolePolicyKey) =>
  inlineDocument(
    "IAMRolePolicy",
    iamClient().getRolePolicy({ RoleName, PolicyName }),
  );

const putPolicy = ({
  RoleName,
  PolicyName,
  PolicyDocument,
}: IAMRolePolicySchema["CreateParams"]) =>
  iamClient().putRolePolicy({
    RoleName,
    PolicyName,
    PolicyDocument: JSON.stringify(PolicyDocument),
  });
