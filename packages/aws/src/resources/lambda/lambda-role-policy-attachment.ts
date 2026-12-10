import * as v from "valibot";
import { resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  AttachRolePolicyInput,
  DetachRolePolicyInput,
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
}>;

export type LambdaRolePolicyAttachmentDependencies = {
  role: LambdaIamRoleInstance;
};

const lambdaRolePolicyAttachment = resource<LambdaRolePolicyAttachmentSchema>({
  type: "aws/lambda/LambdaRolePolicyAttachment",
  provider: "@notation/aws/resources",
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
 * role. Delete succeeds when the policy is already detached or the role is
 * gone.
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
    RoleName: deps.role.output.RoleName,
    PolicyArn:
      "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
  }));

export type LambdaRolePolicyAttachmentInstance = InstanceType<
  typeof LambdaRolePolicyAttachment
>;
