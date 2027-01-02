// Checking level: untested
import { resource, ResourceNotFoundError } from "@notation/resource";
import { policyDocument } from "src/resources/iam/policy-document";
import { samePolicy } from "src/resources/s3-policy-document";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { orMissing } from "src/resources/utils/calls";
import { parsePolicy } from "src/resources/utils/policy-document";
import { iamIdentityCenterClient } from "./client";
import {
  change,
  create,
  permissionSetKeyItems,
  read,
  remove,
  settingTaken,
  type PermissionSetKey,
} from "./shared";

const NAME = "IAMIdentityCenterPermissionSetInlinePolicy";

export type IAMIdentityCenterPermissionSetInlinePolicyUpdateParams = {
  InlinePolicy: PolicyDocument;
};

export type IAMIdentityCenterPermissionSetInlinePolicySchema = {
  Key: PermissionSetKey;
  CreateParams: PermissionSetKey &
    IAMIdentityCenterPermissionSetInlinePolicyUpdateParams;
  UpdateParams: IAMIdentityCenterPermissionSetInlinePolicyUpdateParams;
  ReadResult: {};
};

const iamIdentityCenterPermissionSetInlinePolicy =
  resource<IAMIdentityCenterPermissionSetInlinePolicySchema>({
    type: "aws/sso-admin/IAMIdentityCenterPermissionSetInlinePolicy",
    provider: "@notation/aws/resources/sso-admin",
    deletes: false,
    untested: true,
    // The put replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new policy.
    readLagsCreate: true,
  });

const iamIdentityCenterPermissionSetInlinePolicySchema =
  iamIdentityCenterPermissionSetInlinePolicy.defineSchema({
    ...permissionSetKeyItems,
    /** The whole policy. A permission set has at most one inline policy. */
    InlinePolicy: {
      propertyType: "param",
      presence: "required",
      value: policyDocument(10_240),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The policy that is part of a permission
 * set. Create fails if the permission set has one. Accounts that already use the
 * permission set get a change only after `ProvisionPermissionSet`.
 *
 * Follows the blueprint `aws/sso-admin/permission-set-inline-policy` at version
 * 1.0.0.
 */
export const IAMIdentityCenterPermissionSetInlinePolicy =
  iamIdentityCenterPermissionSetInlinePolicySchema.defineOperations({
    // A policy that someone writes between the read and the put is lost.
    create: async (params) => {
      if (await orMissing(getPolicy(params))) {
        throw settingTaken("an inline policy", params.PermissionSetArn);
      }
      await create(() => putPolicy(params, params.InlinePolicy));
    },

    read: async ({ InstanceArn, PermissionSetArn }, _context, params) => {
      const key = { InstanceArn, PermissionSetArn };
      const live = await getPolicy(key);
      const sent = params?.InlinePolicy;
      const same = sent && samePolicy(withVersion(live), withVersion(sent));
      return { ...key, InlinePolicy: same ? sent : live };
    },

    update: async (key, _patch, { InlinePolicy }) => {
      await change(() => putPolicy(key, InlinePolicy));
    },

    delete: async ({ InstanceArn, PermissionSetArn }) => {
      await remove(
        () =>
          iamIdentityCenterClient().deleteInlinePolicyFromPermissionSet({
            InstanceArn,
            PermissionSetArn,
          }),
        "The permission set still has the policy.",
      );
    },
  });

export type IAMIdentityCenterPermissionSetInlinePolicyInstance = InstanceType<
  typeof IAMIdentityCenterPermissionSetInlinePolicy
>;

/** IAM takes a document without a version for one of the older version. */
const withVersion = (document: PolicyDocument) => ({
  ...document,
  Version: document.Version ?? "2008-10-17",
});

async function getPolicy({
  InstanceArn,
  PermissionSetArn,
}: PermissionSetKey): Promise<PolicyDocument> {
  const { InlinePolicy } = await read(NAME, () =>
    iamIdentityCenterClient().getInlinePolicyForPermissionSet({
      InstanceArn,
      PermissionSetArn,
    }),
  );
  // AWS returns an empty text for a permission set without a policy.
  const document = parsePolicy(InlinePolicy);
  if (!document) throw new ResourceNotFoundError(`${NAME} was not found`);
  return document as PolicyDocument;
}

const putPolicy = (
  { InstanceArn, PermissionSetArn }: PermissionSetKey,
  InlinePolicy: PolicyDocument,
) =>
  iamIdentityCenterClient().putInlinePolicyToPermissionSet({
    InstanceArn,
    PermissionSetArn,
    InlinePolicy: JSON.stringify(InlinePolicy),
  });
