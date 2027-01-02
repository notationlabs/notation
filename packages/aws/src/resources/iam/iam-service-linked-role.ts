// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { iamClient } from "src/resources/utils/aws-clients";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { createError, readError } from "./errors";

export type IAMServiceLinkedRoleKey = { RoleName: string };

export type IAMServiceLinkedRoleUpdateParams = { Description?: string };

export type IAMServiceLinkedRoleSchema = {
  Key: IAMServiceLinkedRoleKey;
  CreateParams: {
    AWSServiceName: string;
    CustomSuffix?: string;
  } & IAMServiceLinkedRoleUpdateParams;
  UpdateParams: IAMServiceLinkedRoleUpdateParams;
  ReadResult: { Arn: string };
};

const iamServiceLinkedRole = resource<IAMServiceLinkedRoleSchema>({
  type: "aws/iam/IAMServiceLinkedRole",
  provider: "@notation/aws/resources",
  deletes: "role that the AWS service uses in the whole account",
  readLagsCreate: true,
});

const iamServiceLinkedRoleSchema = iamServiceLinkedRole.defineSchema({
  /** The name that IAM gives the role. */
  RoleName: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The service that uses the role, such as `ecs.amazonaws.com`. */
  AWSServiceName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected a service, such as ecs.amazonaws.com",
      ),
    ),
  },
  /** The end of the role's name. Only some services accept one. */
  CustomSuffix: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,64}$/,
        "Expected 1 to 64 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  /** Without it, deploy leaves the description as it is. */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\t\n\r\x20-\x7E\u00A1-\u00FF]{0,1000}$/,
        "Expected at most 1,000 Latin characters",
      ),
    ),
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * A role that one AWS service uses in the account. The service defines its
 * trust policy and permissions. Create fails when the account has the role, and
 * deploy doesn't take it over. Delete waits until IAM has checked that the
 * service no longer needs the role.
 *
 * Follows the blueprint `aws/iam/service-linked-role` at version 1.0.0.
 */
export const IAMServiceLinkedRole = iamServiceLinkedRoleSchema.defineOperations(
  {
    create: async ({ AWSServiceName, CustomSuffix, Description }) => {
      let output;
      try {
        output = await iamClient().createServiceLinkedRole({
          AWSServiceName,
          CustomSuffix,
          Description,
        });
      } catch (error) {
        if (matchError(error)?.code === "InvalidInputException") {
          throw new Error(
            `${messageOf(error)} If the account already has this role, leave it out of your code, because Notation doesn't take it over. If an earlier deploy was interrupted, it may have made the role.`,
            { cause: error },
          );
        }
        throw createError(error);
      }
      if (!output.Role?.RoleName) {
        throw new Error(
          `IAM didn't return the name of the new service-linked role for ${AWSServiceName}. Check the roles in IAM before you deploy again.`,
        );
      }
      return { RoleName: output.Role.RoleName };
    },

    // The service and the suffix are left out, because they can't change.
    read: async ({ RoleName }, _context, params) => {
      const role = await getRole(RoleName);
      return {
        RoleName,
        Arn: role.Arn,
        // A service can set a description of its own.
        ...(params?.Description !== undefined && {
          Description: role.Description ?? "",
        }),
      };
    },

    update: async ({ RoleName }, _patch, { Description }) => {
      if (Description === undefined) return;
      await change(() =>
        iamClient().updateRoleDescription({ RoleName, Description }),
      );
    },

    // IAM deletes the role in a task. The context has its ID, so that a
    // repeated attempt doesn't start another one.
    delete: ({ RoleName }, _state, context) =>
      keepContext(context, async () => {
        const iam = iamClient();
        let taskId = context?.taskId as string | undefined;
        if (taskId === undefined) {
          try {
            taskId = (await iam.deleteServiceLinkedRole({ RoleName }))
              .DeletionTaskId;
          } catch (error) {
            const known = matchError(error, iam.deleteServiceLinkedRole);
            if (known?.kind === "not found") return;
            throw mapToStandardError(error, { known });
          }
          throw waiting(`IAM to delete the role ${RoleName}`, context, {
            taskId,
          });
        }
        const deletion = await getDeletion(taskId);
        // IAM can take a moment to find the task that it just started.
        if (!deletion) {
          if (!(await roleExists(RoleName))) return;
          throw waiting(`IAM to delete the role ${RoleName}`, context);
        }
        const { Status, Reason } = deletion;
        if (Status === "SUCCEEDED") return;
        if (Status === "FAILED") {
          throw new ResourceDeletionRefusedError(
            `IAM didn't delete the role ${RoleName}. ${reasonOf(Reason)}Delete what uses the role in its AWS service, then try again.`,
          );
        }
        throw waiting(`IAM to delete the role ${RoleName}`, context);
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this IAMServiceLinkedRole would delete the role while the AWS service still uses it. Declare another one with a new ID instead. Remove this one when nothing needs it.";
      }
      if (!desired || isUnknownAfterApply(desired.Description)) {
        return undefined;
      }
      return previous.Description !== undefined &&
        desired.Description === undefined
        ? 'Deploy can\'t bring back the description that the service gave the role. Set Description to "" or to another text instead of removing it.'
        : undefined;
    },
  },
);

export type IAMServiceLinkedRoleInstance = InstanceType<
  typeof IAMServiceLinkedRole
>;

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /([^.])$/,
    "$1.",
  );

async function getRole(RoleName: string) {
  try {
    const { Role } = await iamClient().getRole({ RoleName });
    if (!Role) throw new ResourceNotFoundError("The role was not found");
    return Role;
  } catch (error) {
    throw ResourceNotFoundError.is(error)
      ? error
      : readError("IAMServiceLinkedRole", error);
  }
}

const roleExists = async (RoleName: string) =>
  (await orMissing(getRole(RoleName))) !== undefined;

/** The status of a deletion, or undefined if IAM can't find the task. */
const getDeletion = (DeletionTaskId: string) =>
  orMissing(
    readOrMissing("The deletion", () =>
      iamClient().getServiceLinkedRoleDeletionStatus({ DeletionTaskId }),
    ),
  );

type Reason = { Reason?: string; RoleUsageList?: object[] } | undefined;

/** What the service says still uses the role. */
function reasonOf(reason: Reason): string {
  const usage = (reason?.RoleUsageList ?? []) as {
    Region?: string;
    Resources?: string[];
  }[];
  const resources = usage
    .map(({ Region, Resources = [] }) => `${Region}: ${Resources.join(", ")}`)
    .join("; ");
  return [reason?.Reason, resources && `Used by ${resources}`]
    .flatMap((text) => (text ? [`${text.replace(/\.$/, "")}. `] : []))
    .join("");
}
