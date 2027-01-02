// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { accountIdValue, ifPresent } from "./shared";

const NAME = "GuardDutyOrganizationAdminAccount";

export type GuardDutyOrganizationAdminAccountKey = { AdminAccountId: string };

export type GuardDutyOrganizationAdminAccountSchema = {
  Key: GuardDutyOrganizationAdminAccountKey;
  CreateParams: GuardDutyOrganizationAdminAccountKey;
  UpdateParams: {};
  ReadResult: {};
};

const guardDutyOrganizationAdminAccount =
  resource<GuardDutyOrganizationAdminAccountSchema>({
    type: "aws/guardduty/GuardDutyOrganizationAdminAccount",
    provider: "@notation/aws/resources/guardduty",
    deletes: "central administration of GuardDuty in the organization",
    requireCreateResult: true,
    untested: true,
    readLagsCreate: true,
  });

const guardDutyOrganizationAdminAccountSchema =
  guardDutyOrganizationAdminAccount.defineSchema({
    /** The account of the organization that administers GuardDuty. */
    AdminAccountId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: accountIdValue,
      rejectReplace: () =>
        "Notation doesn't move the administration of GuardDuty to another account, because the members of the old one would be left behind. Remove the members and this resource first, deploy, and then declare the new administrator.",
    },
  } as const);

/**
 * Untested. Replacement is disabled. The account that administers GuardDuty for
 * an AWS organization in a region. Only the management account can choose it.
 * Create fails when the organization has an administrator, and deploy doesn't
 * take it over.
 *
 * Follows the blueprint `aws/guardduty/organization-admin-account` at version
 * 1.0.0.
 */
export const GuardDutyOrganizationAdminAccount =
  guardDutyOrganizationAdminAccountSchema.defineOperations({
    create: (params, context) =>
      keepContext(context, async () => {
        const { AdminAccountId } = params;
        if (!createdKey(context)) {
          await checkNoAdmin();
          try {
            await guardDutyClient().enableOrganizationAdminAccount({
              AdminAccountId,
            });
          } catch (error) {
            throw mapToStandardCreateError(error);
          }
        }
        await finishCreate(NAME, AdminAccountId, context, async (created) => {
          const admin = await findAdmin(AdminAccountId);
          if (admin?.AdminStatus === "ENABLED") return;
          throw waiting(`GuardDuty to enable ${AdminAccountId}`, created);
        });
      }),

    read: async ({ AdminAccountId }) => {
      checkCreated(NAME, AdminAccountId);
      const admin = await findAdmin(AdminAccountId);
      // GuardDuty still lists an administrator that someone is removing.
      if (!admin || admin.AdminStatus === "DISABLE_IN_PROGRESS") {
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      return { AdminAccountId };
    },

    delete: ({ AdminAccountId }, _state, context) =>
      keepContext(context, async () => {
        const admin = await findAdmin(AdminAccountId);
        if (!admin) return;
        if (admin.AdminStatus !== "DISABLE_IN_PROGRESS" && !context?.disabled) {
          await ifPresent(
            () =>
              guardDutyClient().disableOrganizationAdminAccount({
                AdminAccountId,
              }),
            async () => (await findAdmin(AdminAccountId)) !== undefined,
          );
        }
        throw waiting(`GuardDuty to remove ${AdminAccountId}`, context, {
          disabled: true,
        });
      }),
  });

export type GuardDutyOrganizationAdminAccountInstance = InstanceType<
  typeof GuardDutyOrganizationAdminAccount
>;

const listAdmins = (NextToken?: string) =>
  change(() => guardDutyClient().listOrganizationAdminAccounts({ NextToken }));

const findAdmin = (AdminAccountId: string) =>
  findEntry(
    async (token) => {
      const page = await listAdmins(token);
      return { entries: page.AdminAccounts, next: page.NextToken };
    },
    (entry) => [entry.AdminAccountId],
    [AdminAccountId],
  );

/** Fails if the organization has an administrator, whoever chose it. */
async function checkNoAdmin(): Promise<void> {
  let token: string | undefined;
  do {
    const page = await listAdmins(token);
    const existing = page.AdminAccounts?.[0];
    if (existing?.AdminStatus === "DISABLE_IN_PROGRESS") {
      throw new Error(
        `GuardDuty is still removing the administrator ${existing.AdminAccountId}. Deploy again in a few minutes.`,
      );
    }
    if (existing) {
      throw new Error(
        `Refusing to take over the administration of GuardDuty, which the account ${existing.AdminAccountId} has in this region. An interrupted deploy can have chosen it. If nobody needs it, remove it in GuardDuty and deploy again.`,
      );
    }
    token = page.NextToken || undefined;
  } while (token);
}
