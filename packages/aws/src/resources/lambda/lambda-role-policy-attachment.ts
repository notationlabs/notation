import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  AttachRolePolicyInput,
  DetachRolePolicyInput,
  ListAttachedRolePoliciesOutput,
} from "@notation/blueprints-aws-iam";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { LambdaIamRoleInstance } from ".";

export type LambdaRolePolicyAttachmentSchema = AwsSchema<{
  Key: DetachRolePolicyInput;
  CreateParams: AttachRolePolicyInput;
  ReadResult: AttachRolePolicyInput;
}>;

export type LambdaRolePolicyAttachmentDependencies = {
  role: LambdaIamRoleInstance;
};

const lambdaRolePolicyAttachment = resource<LambdaRolePolicyAttachmentSchema>({
  type: "aws/lambda/LambdaRolePolicyAttachment",
  provider: "@notation/aws/resources",
  deletes: false,
});

const lambdaRolePolicyAttachmentSchema =
  lambdaRolePolicyAttachment.defineSchema({
    RoleName: {
      propertyType: "param",
      presence: "required",
      value: v.string(),
      primaryKey: true,
    },
    PolicyArn: {
      propertyType: "param",
      presence: "required",
      value: v.string(),
      secondaryKey: true,
    },
  } as const);

/**
 * Attaches `AWSLambdaBasicExecutionRole` to a Lambda function's execution
 * role. Read finds the attachment gone when the policy was detached or the
 * role was deleted, so deploy attaches it again. Delete succeeds when the
 * policy is already detached or the role is gone.
 *
 * Follows the blueprint `aws/iam/role-policy-attachment` at version 2.0.0.
 */
export const LambdaRolePolicyAttachment = lambdaRolePolicyAttachmentSchema
  .defineOperations({
    create: async (params) => {
      try {
        await iamClient().attachRolePolicy(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },
    read: async (key) => {
      if (!(await isAttached(key))) {
        throw new ResourceNotFoundError(
          `Role ${key.RoleName} has no attached policy ${key.PolicyArn}`,
        );
      }
      return key;
    },
    delete: async (key) => {
      const iam = iamClient();
      try {
        await iam.detachRolePolicy(key);
      } catch (error) {
        const known = matchError(error, iam.detachRolePolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaRolePolicyAttachmentDependencies>()
  .deriveParams(({ deps }) => ({
    RoleName: deps.role.outputRef("RoleName"),
    PolicyArn:
      "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
  }));

export type LambdaRolePolicyAttachmentInstance = InstanceType<
  typeof LambdaRolePolicyAttachment
>;

// IAM has no call that reads a single attachment, so this pages through
// every policy attached to the role. A role that is gone has no attachments.
async function isAttached(key: AttachRolePolicyInput): Promise<boolean> {
  const iam = iamClient();
  let Marker: string | undefined;
  do {
    let page: ListAttachedRolePoliciesOutput;
    try {
      page = await iam.listAttachedRolePolicies({
        RoleName: key.RoleName,
        Marker,
      });
    } catch (error) {
      const known = matchError(error, iam.listAttachedRolePolicies);
      if (known?.kind === "not found") return false;
      throw mapToStandardError(error, { known });
    }
    if (page.AttachedPolicies.some((p) => p.PolicyArn === key.PolicyArn)) {
      return true;
    }
    Marker = page.IsTruncated ? page.Marker : undefined;
  } while (Marker);
  return false;
}
