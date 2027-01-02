// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { findEntry } from "src/resources/utils/find-entry";
import { organizationsClient } from "./client";
import { OrganizationsPolicy } from "./organizations-policy";
import { create, read, remove, targetIdValue } from "./shared";

const NAME = "OrganizationsPolicyAttachment";

export type OrganizationsPolicyAttachmentKey = {
  PolicyId: string;
  TargetId: string;
};

export type OrganizationsPolicyAttachmentSchema = {
  Key: OrganizationsPolicyAttachmentKey;
  CreateParams: OrganizationsPolicyAttachmentKey;
  UpdateParams: {};
  ReadResult: {};
};

const organizationsPolicyAttachment =
  resource<OrganizationsPolicyAttachmentSchema>({
    type: "aws/organizations/OrganizationsPolicyAttachment",
    provider: "@notation/aws/resources/organizations",
    deletes: "limits on the target",
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new attachment.
    readLagsCreate: true,
    // AWS only deletes a policy that is detached from everything.
    blocksDeleteOf: [OrganizationsPolicy.type],
  });

const organizationsPolicyAttachmentSchema =
  organizationsPolicyAttachment.defineSchema({
    PolicyId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^p-[0-9a-zA-Z_]{8,128}$/,
          "Expected the ID of a policy, such as p-0123456789",
        ),
      ),
    },
    /** The root, organizational unit or account that the policy applies to. */
    TargetId: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: targetIdValue,
    },
  } as const);

/**
 * Untested. Replacement is disabled. Applies a policy to the root, a unit or an
 * account. Create fails if the policy is already attached there. Delete
 * succeeds if it is already detached.
 *
 * Follows the blueprint `aws/organizations/policy-attachment` at version 1.0.0.
 */
export const OrganizationsPolicyAttachment =
  organizationsPolicyAttachmentSchema.defineOperations({
    // AWS itself refuses a policy that is already attached.
    create: async ({ PolicyId, TargetId }) => {
      await create(
        () => organizationsClient().attachPolicy({ PolicyId, TargetId }),
        `The policy ${PolicyId} is already attached to ${TargetId}, and Notation can't confirm that this deployment attached it. If you changed the ID of the resource in your code, change it back. Otherwise, leave the attachment out of your code, or detach the policy and deploy again.`,
      );
    },

    read: async (key) => {
      const target = await read(NAME, () =>
        findEntry(
          async (NextToken) => {
            const page = await organizationsClient().listTargetsForPolicy({
              PolicyId: key.PolicyId,
              NextToken,
            });
            return { entries: page.Targets, next: page.NextToken };
          },
          ({ TargetId }) => [TargetId],
          [key.TargetId],
        ),
      );
      if (!target) throw new ResourceNotFoundError(`${NAME} was not found`);
      return { ...key };
    },

    delete: async ({ PolicyId, TargetId }) => {
      await remove(
        () => organizationsClient().detachPolicy({ PolicyId, TargetId }),
        "The policy is still attached. AWS keeps at least one service control policy on each root, unit and account, and never detaches RCPFullAWSAccess.",
      );
    },
  });

export type OrganizationsPolicyAttachmentInstance = InstanceType<
  typeof OrganizationsPolicyAttachment
>;
