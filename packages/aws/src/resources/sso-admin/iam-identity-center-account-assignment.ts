// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import { findEntry } from "src/resources/utils/find-entry";
import { keepContext, waiting } from "src/resources/utils/wait";
import { iamIdentityCenterClient } from "./client";
import {
  change,
  create,
  createStatus,
  instanceArnValue,
  permissionSetArnValue,
  read,
  remove,
} from "./shared";

const NAME = "IAMIdentityCenterAccountAssignment";

export type IAMIdentityCenterAccountAssignmentKey = {
  InstanceArn: string;
  TargetId: string;
  PermissionSetArn: string;
  PrincipalType: "USER" | "GROUP";
  PrincipalId: string;
};

export type IAMIdentityCenterAccountAssignmentSchema = {
  Key: IAMIdentityCenterAccountAssignmentKey;
  CreateParams: IAMIdentityCenterAccountAssignmentKey;
  UpdateParams: {};
  ReadResult: {};
};

const iamIdentityCenterAccountAssignment =
  resource<IAMIdentityCenterAccountAssignmentSchema>({
    type: "aws/sso-admin/IAMIdentityCenterAccountAssignment",
    provider: "@notation/aws/resources/sso-admin",
    deletes: "access to the account",
    untested: true,
    // The blueprint doesn't say that AWS refuses an assignment that exists.
    requireCreateResult: true,
    // Nor does it say how soon a read finds a new one.
    readLagsCreate: true,
  });

const iamIdentityCenterAccountAssignmentSchema =
  iamIdentityCenterAccountAssignment.defineSchema({
    InstanceArn: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: instanceArnValue,
    },
    /** The ID of the AWS account. */
    TargetId: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(/^\d{12}$/, "Expected the 12 digits of an account ID"),
      ),
    },
    /** What the user or group may do in the account. */
    PermissionSetArn: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: permissionSetArnValue,
    },
    PrincipalType: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.picklist(["USER", "GROUP"]),
    },
    /** The ID of the user or group in the identity store, not its name. */
    PrincipalId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^([0-9a-f]{10}-|)[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}$/,
          "Expected the ID of a user or group",
        ),
      ),
    },
  } as const);

/**
 * Untested. Replacement is disabled. Gives a user or a group access to an AWS
 * account with a permission set. Create fails if they have it. Create and delete
 * wait until IAM Identity Center has changed the account.
 *
 * Follows the blueprint `aws/sso-admin/account-assignment` at version 1.0.0.
 */
export const IAMIdentityCenterAccountAssignment =
  iamIdentityCenterAccountAssignmentSchema.defineOperations({
    create: (params, context) =>
      keepContext(context, async () => {
        const { InstanceArn } = params;
        const { requestId } = context ?? {};
        let status: Status;
        if (typeof requestId === "string") {
          const answer = await createStatus(
            `the request ${requestId} for access to ${params.TargetId}`,
            context,
            () =>
              iamIdentityCenterClient().describeAccountAssignmentCreationStatus(
                {
                  InstanceArn,
                  AccountAssignmentCreationRequestId: requestId,
                },
              ),
          );
          status = answer.AccountAssignmentCreationStatus;
        } else {
          // Deploy takes over an assignment that someone else makes between
          // this read and the create.
          if (await findAssignment(params)) {
            throw new Error(
              `The ${nameOf(params)} already has this access to ${params.TargetId}, and Notation can't confirm that this deployment gave it. If you changed the ID of the resource in your code, change it back. Otherwise, leave it out of your code, or remove the assignment in IAM Identity Center and deploy again.`,
            );
          }
          const answer = await create(() =>
            iamIdentityCenterClient().createAccountAssignment(request(params)),
          );
          status = answer.AccountAssignmentCreationStatus;
        }
        if (status?.Status === "SUCCEEDED") return;
        if (status?.Status === "FAILED") {
          throw new Error(
            `IAM Identity Center couldn't give the ${nameOf(params)} access to ${params.TargetId}: ${status.FailureReason}. If the assignment is listed there, remove it before you deploy again.`,
          );
        }
        const id = status?.RequestId ?? requestId;
        if (!id) {
          throw new ResourceCreationUnknownError(
            `IAM Identity Center returned no request for the access to ${params.TargetId}. Look for the assignment there before you deploy again.`,
          );
        }
        throw waiting(
          `IAM Identity Center to give access to ${params.TargetId}`,
          context,
          { requestId: id },
        );
      }),

    read: async (key) => {
      if (!(await findAssignment(key))) {
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      return { ...key };
    },

    delete: (key, _state, context) =>
      keepContext(context, async () => {
        const { InstanceArn, TargetId } = key;
        const { requestId } = context ?? {};
        let status: Status;
        if (typeof requestId === "string") {
          const answer = await change(() =>
            iamIdentityCenterClient().describeAccountAssignmentDeletionStatus({
              InstanceArn,
              AccountAssignmentDeletionRequestId: requestId,
            }),
          );
          status = answer.AccountAssignmentDeletionStatus;
        } else {
          // No read first. It could miss a new assignment, and the access would
          // then stay without a record of it.
          const answer = await remove(
            () =>
              iamIdentityCenterClient().deleteAccountAssignment(request(key)),
            "The assignment still exists.",
          );
          if (!answer) return;
          status = answer.AccountAssignmentDeletionStatus;
        }
        if (status?.Status === "SUCCEEDED") return;
        if (status?.Status === "FAILED") {
          if (!(await findAssignment(key))) return;
          throw new Error(
            `IAM Identity Center couldn't take the access to ${TargetId} away from the ${nameOf(key)}: ${status.FailureReason}. They can still use the account.`,
          );
        }
        throw waiting(
          `IAM Identity Center to remove access to ${TargetId}`,
          context,
          { requestId: status?.RequestId ?? requestId },
        );
      }),
  });

export type IAMIdentityCenterAccountAssignmentInstance = InstanceType<
  typeof IAMIdentityCenterAccountAssignment
>;

type Status =
  { Status?: string; RequestId?: string; FailureReason?: string } | undefined;

const nameOf = ({
  PrincipalType,
  PrincipalId,
}: IAMIdentityCenterAccountAssignmentKey) =>
  `${PrincipalType === "USER" ? "user" : "group"} ${PrincipalId}`;

const request = ({
  InstanceArn,
  TargetId,
  PermissionSetArn,
  PrincipalType,
  PrincipalId,
}: IAMIdentityCenterAccountAssignmentKey) => ({
  InstanceArn,
  TargetId,
  TargetType: "AWS_ACCOUNT" as const,
  PermissionSetArn,
  PrincipalType,
  PrincipalId,
});

const findAssignment = (key: IAMIdentityCenterAccountAssignmentKey) =>
  orMissing(
    read(NAME, () =>
      findEntry(
        async (NextToken) => {
          const page = await iamIdentityCenterClient().listAccountAssignments({
            InstanceArn: key.InstanceArn,
            AccountId: key.TargetId,
            PermissionSetArn: key.PermissionSetArn,
            NextToken,
          });
          return { entries: page.AccountAssignments, next: page.NextToken };
        },
        (entry) => [entry.PrincipalType, entry.PrincipalId],
        [key.PrincipalType, key.PrincipalId],
      ),
    ),
  );
